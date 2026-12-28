"""Kurulum raporu ve metinler. Metinler installer/i18n içinde, web ile ortaktır."""
import json
import time
from functools import lru_cache

from . import paths, rules


@lru_cache(maxsize=None)
def texts(language: str) -> dict:
    return json.loads((paths.INSTALLER / "i18n" / f"{language}.json").read_text(encoding="utf-8"))


def text(key: str, language: str = "tr", **params) -> str:
    value = texts(language).get(key, key)
    for name, param in params.items():
        value = value.replace("{" + name + "}", str(param))
    return value


def build_report(state: dict, language: str = "tr") -> str:
    """Parola ve anahtar içermez; destek için paylaşılabilir."""
    if not state:
        return ""
    t = lambda key, **params: text(key, language, **params)  # noqa: E731
    config, result = state["config"], state.get("result", {})
    names = rules.hosts(config)
    stamp = lambda value: time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime(value)) if value else "-"  # noqa: E731
    lines = [
        t("report.title"), "=" * 48,
        f"{t('report.version')}: {state['version']}",
        f"{t('report.status')}: {t('status.' + state['status'])}",
        f"{t('report.started')}: {stamp(state['created_at'])}",
        f"{t('report.finished')}: {stamp(state.get('finished_at'))}", "",
        f"{t('field.public_ip')}: {config['public_ip']}",
        f"{t('report.address')}: {result.get('url', '-')}",
        f"{t('done.login')}: {config['admin_email']}",
        f"{t('field.admin_user')}: {config['admin_user']}",
        f"{t('report.two_factor')}: {t('yes' if state.get('two_factor') else 'no')}",
        f"{t('field.container_name')}: {config['container_name']}",
        f"{t('field.shell_user')}: {config['shell_user']}", "",
        t("report.steps"),
    ]
    for step in state["steps"]:
        seconds = f" ({step['finished_at'] - step['started_at']:.0f} s)" if step.get("finished_at") and step.get("started_at") else ""
        note = f" - {t('warning.' + step['warning'])}" if step.get("warning") else ""
        lines.append(f"  [{t('step_status.' + step['status'])}] {t('step.' + step['id'])}{seconds}{note}")
    if state.get("error"):
        error = state["error"]
        lines += ["", f"{t('report.error')}: {t('error.' + error['code'], **error.get('params', {}))}", f"  {error['detail']}"]
    if state.get("services"):
        lines += ["", t("report.services")] + [f"  {t('service.' + s['id'])}: {t('health.' + s['status'])}" for s in state["services"]]
    if config["domain"]:
        from .dnscheck import wanted_records
        lines += ["", t("report.dns")]
        for row in wanted_records(config, names):
            lines.append(f"  {row['type']:<5} {row['name']:<36} {str(row.get('priority', '')):<3} {row['value']}  TTL {row['ttl']}")
    lines += ["", f"{t('report.log')}: {paths.LOG_FILE}", f"{t('report.backups')}: {result.get('backups', '-')}"]
    return "\n".join(lines) + "\n"
