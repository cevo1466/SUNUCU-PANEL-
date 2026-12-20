import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";

async function temp(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "panel-release-"));
  t.after(() => fs.rm(dir, {recursive:true,force:true}));
  return dir;
}
const read = name => fs.readFile(name, "utf8");
const script = (dir, name, code) => fs.writeFile(path.join(dir,name),"#!/bin/sh\n"+code+"\n",{mode:0o700});
function run(cwd, cmd, env = {}) {
  return spawnSync("bash",["-ec",cmd],{cwd,encoding:"utf8",timeout:5000,
    env:{PATH:cwd+":/usr/bin:/bin",...env}});
}

test("readiness needs this boot plus a 200 on API, web and proxy", async t => {
  const dir = await temp(t);
  const check = (await read("panel-ready.sh")).replace("/run/panel-boot-ready","./marker")
    .replace("/etc/nginx/conf.d/studio-panel-ssl.conf","./ssl");
  await fs.writeFile(path.join(dir,"ready.sh"),check);
  await script(dir,"docker",'shift 2\nexec "$@"');
  await script(dir,"curl",'echo "$@" >> hits\ncase "$*" in *"$FAIL"*) echo 502;; *) echo 200;; esac');
  const probe = (FAIL="none")=>run(dir,"source ready.sh; panel_ready panel",{FAIL,PANEL_HOSTNAME:"panel.invalid"}).status;
  assert.equal(probe(),1);
  await fs.writeFile(path.join(dir,"marker"),"");
  assert.equal(probe(),0);
  for(const endpoint of ["3001","3000","127.0.0.1/login"]) assert.equal(probe(endpoint),1);
  await fs.writeFile(path.join(dir,"ssl"),"ssl");
  assert.equal(probe("https://panel.invalid/"),1);
  assert.equal(probe(),0);
});

test("a failed rollout restores previous files and image, and still returns failure",async t=>{
  const dir = await temp(t);
  await fs.mkdir(path.join(dir,"data/vhosts/studio-panel"),{recursive:true});
  await fs.writeFile(path.join(dir,".env"),"PANEL_CONTAINER_NAME=panel\n");
  await fs.writeFile(path.join(dir,"panel-ready.sh"),'wait_for_panel(){ echo "health $*" >> audit; [[ "$*" = "panel legacy" ]]; }\n');
  await fs.writeFile(path.join(dir,"update.sh"),(await read("update.sh")).replace("$EUID","0"));
  await script(dir,"docker",[
    'case "$1" in',
    'inspect) echo prior-image;;',
    'run) for arg do last=$arg; done; echo "$last" >> audit; touch "$(ls -d data/upgrade-backups/*)/snapshot-ready";;',
    '*) echo "$@" >> audit;; esac'
  ].join("\n"));
  const result=run(dir,"bash update.sh");
  assert.equal(result.status,1,result.stderr);
  assert.match(await read(path.join(dir,"audit")),/install\n.*up .*\nhealth panel\n.*stop panel\nrollback\ntag prior-image panel:local\n.*up .*\nhealth panel legacy/);
  const update=await read("update.sh");
  assert.match(update,/rsync .*--delete .*--exclude=\/db\/\.pgdata\//);
});

test("failed domain change leaves the old .env in place for another attempt",async t=>{
  const dir=await temp(t);
  const original="PANEL_CONTAINER_NAME=panel\nPANEL_DOMAIN_PENDING=1\nPANEL_HOSTNAME=panel.invalid\nSERVER_PUBLIC_IP=192.0.2.1\n";
  await fs.writeFile(path.join(dir,".env"),original);
  await fs.writeFile(path.join(dir,"configure.sh"),(await read("configure-domain.sh")).replace("$EUID","0").replaceAll("/dev/tty","/dev/stdin"));
  await fs.writeFile(path.join(dir,"panel-ready.sh"),'wait_for_panel(){ return 1; }\n');
  await script(dir,"docker",'echo "$@" >> audit');
  const result=run(dir,"printf 'unit.example.org\\n\\n\\n' | bash configure.sh");
  assert.equal(result.status,1,result.stderr);
  assert.equal(await read(path.join(dir,".env")),original);
  const audit=await read(path.join(dir,"audit"));
  assert.match(audit,/\.env\.domain\..*up -d/);
  assert.match(audit,/\.env -f .*up -d/);
  assert.equal((await fs.readdir(dir)).some(x=>x.startsWith(".env.domain.")),false);
});

test("custom SSL alerts still run on an empty certbot inventory",async t=>{
  const dir=await temp(t);
  await fs.copyFile("ops/scripts/ssl-renew.sh",path.join(dir,"renew.sh"));
  for(const command of ["docker","certbot","db-query.mjs"]) await script(dir,command,"exit 0");
  await script(dir,"id","echo 0");
  await script(dir,"node",'case "$1" in *db-query.mjs) printf "unit.invalid\\t7\\n";; esac');
  const alarm=path.join(dir,"alerts");
  const result=run(dir,"bash renew.sh",{STUDIO_PANEL_SSL_STATE_DIR:dir,STUDIO_PANEL_SSL_ALARM_LOG:alarm});
  assert.equal(result.status,0,result.stderr);
  assert.match(await read(alarm),/unit.invalid custom_days_left=7/);
});
