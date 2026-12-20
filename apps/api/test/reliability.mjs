import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";

const domain = "load.invalid";
const root = await fs.mkdtemp(path.join(os.tmpdir(), "panel-upload-"));
process.env.VHOSTS_ROOT = root;
test.after(() => fs.rm(root, { recursive: true, force: true }));

test("incomplete uploads leave original bytes, permissions and directory intact", async () => {
  const { saveUploadedStream } = await import("../dist/lib/files.js");
  const dir = path.join(root, domain);
  const file = path.join(dir, "site.txt");
  await fs.mkdir(dir);
  await fs.writeFile(file, "live", { mode: 0o600 });
  const upload = stream => saveUploadedStream(domain, ".", "site.txt", stream);
  async function* interrupted() { yield "half"; throw Error("interrupted"); }
  for (const stream of [Readable.from(interrupted()), Object.assign(Readable.from(["half"]), { truncated: true })]) {
    await assert.rejects(upload(stream));
    assert.equal(await fs.readFile(file, "utf8"), "live");
    assert.deepEqual(await fs.readdir(dir), ["site.txt"]);
  }
  await upload(Readable.from(["done"]));
  assert.equal(await fs.readFile(file, "utf8"), "done");
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
});

test("archives are distinct even within one millisecond", async () => {
  const { backupNameForNow } = await import("../dist/lib/backup-storage.js");
  const now = new Date();
  assert.equal(new Set(Array.from({length: 100}, () => backupNameForNow(now))).size, 100);
});

test("MX replacement uses one batch, records old values and surfaces partial failure", async () => {
  const { CloudflareClient } = await import("../dist/lib/cloudflare.js");
  const { pushDomainDnsToCloudflare } = await import("../dist/lib/dnsProvision.js");
  const previous = { id:"old", type:"MX", name:domain, content:"old." + domain, priority:10 };
  const changes = [], history = [];
  const pg = { async query(sql, args) {
    if (sql.includes("INSERT INTO dns_change_history")) history.push(JSON.parse(args[2]));
    return { rows: [
      {id:1, record_type:"MX", name:domain, content:"mail." + domain, priority:10, ttl:300},
      {id:2, record_type:"A", name:"mail." + domain, content:"192.0.2.1", ttl:300}
    ] };
  }};
  const client = new CloudflareClient({apiToken:"mock", async fetchImpl(url, init) {
    let result = url.includes("dns_records") ? [previous] : [{id:"zone",name:domain}];
    if (init.method && init.method !== "GET") {
      changes.push({method:init.method,path:new URL(url).pathname,body:JSON.parse(init.body)});
      if (url.endsWith("/batch")) return Response.json({success:false,errors:[{message:"batch rejected"}]}, {status:400});
      result = {id:"added",...JSON.parse(init.body)};
    }
    return Response.json({success:true,result});
  }});
  const response = await pushDomainDnsToCloudflare(pg,client,1,domain);
  assert.deepEqual(history, [[previous]]);
  assert.deepEqual(changes.map(c=>c.method),["POST","POST"]);
  assert.ok(changes[0].path.endsWith("/dns_records/batch"));
  assert.deepEqual(changes[0].body.deletes,[{id:"old"}]);
  assert.equal(changes[0].body.posts[0].type,"MX");
  assert.equal(response.status,"partial");
  assert.deepEqual(response.results[0].removed,[]);
});

test("search requests UIDs and draft MIME carries the Bcc, reply headers and attachment", async t => {
  const { saveDraft, listMessages } = await import("../dist/lib/webmail-mail.js");
  const { closeAllImap } = await import("../dist/lib/webmail-imap.js");
  const mock = (method,fn) => t.mock.method(ImapFlow.prototype,method,fn);
  const identity = {address:"test@load.invalid",sessionId:"test",password:"mock"};
  let raw;
  mock("connect",async () => {});
  mock("logout",async () => {});
  mock("getMailboxLock",async () => ({release(){}}));
  mock("search",async (_,options) => { assert.equal(options.uid,true); return [14,90]; });
  mock("fetch",async function* (ids,_,options) {
    assert.equal(options.uid,true);
    for (const uid of ids) yield {uid};
  });
  mock("list",async () => [{path:"Drafts"}]);
  mock("status",async () => ({}));
  mock("append",async (box, data) => {assert.equal(box,"Drafts"); raw=data;});
  try {
    const list = await listMessages(identity,"INBOX",{search:"abc", limit:1});
    assert.equal(list.messages[0].uid,90);
    await saveDraft(identity,{subject:"Test",bcc:"copy@load.invalid",text:"draft",
      inReplyTo:"<prev@load.invalid>",attachments:[{filename:"file.txt",content:Buffer.from("data")}]});
    const parsed = await simpleParser(raw);
    assert.equal(parsed.bcc.value[0].address,"copy@load.invalid");
    assert.equal(parsed.inReplyTo,"<prev@load.invalid>");
    assert.equal(parsed.attachments[0].content.toString(),"data");
  } finally { await closeAllImap(); }
});

test("S3 copy is registered only after matching readback", async t => {
  const { S3Client } = await import("@aws-sdk/client-s3");
  const { copyRemote } = await import("../dist/lib/remote-backup.js");
  Object.assign(process.env,{BACKUP_S3_BUCKET:"mock-bucket",BACKUP_S3_ACCESS_KEY:"mock",
    BACKUP_S3_SECRET_KEY:"mock",BACKUP_S3_REGION:"auto",BACKUP_S3_ENDPOINT:"https://mock.invalid"});
  let bytes, mismatch = true;
  t.mock.method(S3Client.prototype,"send",async command=>{
    if(command.constructor.name==="PutObjectCommand") {
      bytes = Buffer.from(command.input.Body);
      return {ETag:"mock"};
    }
    assert.equal(command.constructor.name,"GetObjectCommand");
    return {Body:Readable.from([mismatch ? Buffer.from("wrong") : bytes])};
  });
  const calls=[];
  const pg = {query:async (sql,args)=>calls.push(args)};
  const backup = {name:"backup.tar.gz",absolutePath:path.join(root,"backup.tar.gz")};
  await fs.writeFile(backup.absolutePath,"unit test");
  await assert.rejects(copyRemote(pg,1,backup),/uyuşmuyor/);
  assert.equal(calls.length,0);
  mismatch = false;
  await copyRemote(pg,1,backup);
  assert.equal(calls.length,1);
  assert.equal(bytes.toString(),"unit test");
});
