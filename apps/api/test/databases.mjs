// Isolated integration environment only. Never target a production panel.
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { Pool, Client } from "pg";
import mysql from "mysql2/promise";
import { env } from "../dist/env.js";
import { createDatabase, dropDatabase, mysqlConnection } from "../dist/lib/databases.js";
import { runSnapshot, runVerification, drainJobs } from "../dist/lib/backup-jobs.js";
import { stageDatabase } from "../dist/lib/stage-database.js";
import { restoreBackup } from "../dist/lib/backup-restore.js";
import { BACKUP_ROOT } from "../dist/lib/backup-storage.js";
import { withDomainLock } from "../dist/lib/domain-lock.js";
import { deleteEntry } from "../dist/lib/files.js";
import { buildServer } from "../dist/server.js";

test("PostgreSQL + MariaDB recovery, locking, job persistence and trash", {skip:process.env.PANEL_TEST_DATABASES !== "1"}, async t => {
  assert.ok(!process.env.BACKUP_S3_BUCKET, "Use a dedicated test environment without a remote bucket");
  const pg = new Pool({connectionString:env.DATABASE_URL});
  const tag = "test" + randomBytes(6).toString("hex");
  const name = tag + ".invalid";
  const root = path.join(env.VHOSTS_ROOT, name);
  const saved = [];
  const dbs = [];
  const maria = await mysql.createConnection({...mysqlConnection(),user:process.env.MYSQL_ADMIN_USER,password:process.env.MYSQL_ADMIN_PASSWORD});
  const execPg = async (database, sql) => {
    const url = new URL(env.DATABASE_URL);
    url.pathname = "/" + database;
    const client = new Client({connectionString:url.toString()});
    await client.connect();
    try { return (await client.query(sql)).rows; } finally { await client.end(); }
  };
  t.after(async () => {
    for(const [engine, database] of saved) {
      assert.match(database, /^sp_old_[a-f0-9]{24}$/);
      await (engine === "mysql" ? maria : pg).query("DROP DATABASE " + database);
    }
    for(const db of dbs) await dropDatabase(pg, db.row);
    await maria.end();
    for (const table of ["panel_trash", "panel_jobs", "backup_runs"])
      await pg.query("DELETE FROM " + table + " WHERE domain_name=$1",[name]);
    await pg.query("DELETE FROM users WHERE username=$1",[tag]);
    await pg.end();
    await fs.rm(root,{recursive:true,force:true});
    await fs.rm(path.join(BACKUP_ROOT,name),{recursive:true,force:true});
  });
  await fs.mkdir(root,{recursive:true});
  const {rows:[user]} = await pg.query("INSERT INTO users(username,email,password_hash) VALUES ($1,$2,'test') RETURNING id",[tag,tag+"@example.invalid"]);
  const {rows:[domain]} = await pg.query("INSERT INTO domains(user_id,domain_name,directory_path) VALUES ($1,$2,$3) RETURNING id",[user.id,name,root]);
  await withDomainLock(name, () => assert.rejects(runSnapshot(pg,name), {statusCode:409}));
  const file = path.join(root,"index.txt");
  await fs.writeFile(file,"archived");
  for (const engine of ["postgres","mysql"]) {
    const db = await createDatabase(pg,{domainId:domain.id,engine,dbName:tag,dbUser:tag});
    dbs.push(db);
    const query = engine === "mysql" ? sql=>maria.query(sql) : sql=>execPg(tag,sql);
    const table = (engine === "mysql" ? tag+"." : "")+"sample";
    await query("CREATE TABLE "+table+" (id INT)");
    await query("INSERT INTO "+table+" VALUES (42)");
    const bad = path.join(root,"bad.sql");
    await fs.writeFile(bad,"CREATE TABLE demo(id int);\nNOT VALID SQL;\n");
    await assert.rejects(stageDatabase(engine,bad,{name:tag,owner:tag}), /failed|syntax/i);
    await fs.unlink(bad);
  }
  await pg.query("INSERT INTO panel_jobs(domain_id,domain_name,actor,task) VALUES($1,$2,$3,'snapshot')",[domain.id,name,user.id]);
  await drainJobs(pg);
  let job;
  for (let i=0; i<100; i++) {
    [job] = (await pg.query("SELECT state,detail FROM panel_jobs WHERE domain_id=$1",[domain.id])).rows;
    if (!["running","queued"].includes(job.state)) break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(job.state,"ok", job.detail);
  const check = await runVerification(pg,name,job.detail);
  assert.ok(check.ok,check.error);
  assert.equal(check.detail.databases_loaded.length,2);
  await fs.writeFile(file,"live");
  await execPg(tag,"UPDATE sample SET id=77");
  await maria.query("UPDATE "+tag+".sample SET id=77");
  const result = await restoreBackup(pg,name,job.detail,{restoreDatabases:true});
  for (const [key,db] of Object.entries(result.recovery_databases)) saved.push([key.split(":")[0],db]);
  assert.equal(await fs.readFile(file,"utf8"),"archived");
  assert.equal(await fs.readFile(path.join(result.quarantine_dir,"index.txt"),"utf8"),"live");
  await fs.rm(result.quarantine_dir,{recursive:true});
  for(const [engine,database] of saved){
    const read = async db => engine==="postgres" ? (await execPg(db,"SELECT * FROM sample"))[0].id :
      (await maria.query("SELECT * FROM "+db+".sample"))[0][0].id;
    assert.equal(await read(database),77);
    assert.equal(await read(tag),42);
  }
  await deleteEntry(name,"index.txt",pg,domain.id);
  const {rows:[trash]} = await pg.query("SELECT * FROM panel_trash WHERE domain_id=$1",[domain.id]);
  const app = await buildServer();
  try {
    const payload = {attachments:[{filename:"size.txt", content:Buffer.alloc(25*1024*1024).toString("base64")}]};
    for (const route of ["send","draft"]) {
      const response = await app.inject({method:"POST",url:"/api/webmail/"+route,payload});
      assert.equal(response.statusCode,401,response.body);
    }
    const url = "/api/operations/trash/"+trash.id+"/restore";
    assert.equal((await app.inject({method:"POST",url})).statusCode,401);
    const {createSession,SESSION_COOKIE_NAME} = await import("../dist/lib/session.js");
    const session = await createSession(pg,user.id);
    const cookies = {[SESSION_COOKIE_NAME]: session.token};
    await fs.writeFile(file,"conflict");
    assert.equal((await app.inject({method:"POST",url,cookies})).statusCode,409);
    await fs.unlink(file);
    const restored = await app.inject({method:"POST",url,cookies});
    assert.equal(restored.statusCode,200,restored.body);
    assert.equal(await fs.readFile(file,"utf8"),"archived");
    // Simulate an unavailable source volume. Neither engine may be dropped.
    const offline = root+"-offline";
    await fs.rename(root,offline);
    try {
      const deletion = await app.inject({method:"DELETE",url:"/api/domains/"+domain.id,cookies,payload:{confirm:name}});
      assert.equal(deletion.statusCode,409,deletion.body);
      assert.equal((await execPg(tag,"SELECT * FROM sample"))[0].id,42);
      assert.equal((await maria.query("SELECT * FROM "+tag+".sample"))[0][0].id,42);
      assert.equal((await pg.query("SELECT id FROM panel_databases WHERE domain_id=$1",[domain.id])).rowCount,2);
    } finally { await fs.rename(offline,root); }
  } finally { await app.close(); }
});
