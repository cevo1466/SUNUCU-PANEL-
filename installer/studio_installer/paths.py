"""Dosya konumları tek yerdedir; testler STUDIO_INSTALLER_* ile başka kök verir."""
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
INSTALLER = ROOT / "installer"
ENV_FILE = ROOT / ".env"
DATA_DIR = ROOT / "data"

# Yeniden başlatmada da kalan, sır içermeyen kayıt: seçimler, adımlar, günlük.
STATE_DIR = Path(os.environ.get("STUDIO_INSTALLER_STATE", "/var/lib/studio-panel-install"))
STATE_FILE = STATE_DIR / "state.json"
DRAFT_FILE = STATE_DIR / "draft.json"
LOG_FILE = STATE_DIR / "install.log"
LOCK_FILE = STATE_DIR / "lock"

# Bellekteki dosya sistemi: parola yalnız burada bekler, sunucu kapanınca kaybolur.
RUN_DIR = Path(os.environ.get("STUDIO_INSTALLER_RUN", "/run/studio-panel-install"))
SECRETS_FILE = RUN_DIR / "secrets.json"
CONTROL_SOCKET = RUN_DIR / "control.sock"

WEB_UNIT = "studio-panel-install-web"
ENGINE_UNIT = "studio-panel-install-run"
DEFAULT_PORT = 8484
# Alan adı hazır olana kadar panele açılan tünelin bilgisayardaki portu.
PANEL_TUNNEL_PORT = 8485


def private_dir(path: Path) -> Path:
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(path, 0o700)
    return path


def write_private(path: Path, text: str) -> None:
    """Yarım dosya bırakmadan, yalnız root'un okuyacağı biçimde yazar."""
    private_dir(path.parent)
    temp = path.with_name(f".{path.name}.{os.getpid()}")
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp, path)
    except BaseException:
        temp.unlink(missing_ok=True)
        raise
