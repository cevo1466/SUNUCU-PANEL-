import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { rootArgs } from "./root.js";

const execFileAsync = promisify(execFile);

// sudoers'ta SADECE bu script'e, SADECE domain adı argümanıyla şifresiz
// çalışma izni tanımlanmalıdır (bkz. PROD-DEPLOYMENT.md). Script kendi içinde
// domain adını regex ile doğrular. Gerçek nginx bu container'da DEĞİL, ayrı
// bir Docker container'ında (`proxy-server`) çalışıyor — script config'i
// paylaşılan /etc/nginx/conf.d/'ye kopyaladıktan sonra `docker exec
// proxy-server nginx -t/-s reload` ile orada doğrulayıp devreye alır. Sudo
// yapılandırılı değilse veya docker'a erişim yoksa hata yakalanıp kullanıcıya
// "config üretildi ama uygulanamadı" olarak bildirilir.
export async function applyNginxConfig(domainName: string): Promise<{ applied: boolean; error?: string }> {
  try {
    await execFileAsync("sudo", rootArgs("deploy-vhost.sh", domainName), { timeout: 15_000 });
    return { applied: true };
  } catch (err) {
    const message =
      err && typeof err === "object" && "stderr" in err && (err as { stderr?: string }).stderr
        ? (err as { stderr: string }).stderr.trim()
        : (err as Error).message;
    return { applied: false, error: message };
  }
}
