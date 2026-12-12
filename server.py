from __future__ import annotations

import getpass
import hashlib
import json
import mimetypes
import os
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
from collections import Counter, deque
from datetime import datetime
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import download_fonts

# =========================================================================
# CONFIGURATION & CHEMINS
# =========================================================================
BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
PUBLIC_DIR = BASE_DIR / "public"
BACKUPS_DIR = DATA_DIR / "backups"

FICHES_PATH = DATA_DIR / "fiches.json"
FICHES_NUIT_PATH = DATA_DIR / "fiches_nuit.json"
COLORS_PATH = DATA_DIR / "colors.json"
USER_DATA_PATH = DATA_DIR / "user_data.json"
PROMPTS_PATH = DATA_DIR / "prompts.json"
PROMPT_TXT_PATH = BASE_DIR / "prompt.txt"

ENV_PATH = BASE_DIR / ".env"
SESSIONS_PATH = DATA_DIR / "sessions.json"


def load_dotenv(path: Path) -> None:
    """Charge les variables d'environnement depuis .env s'il existe."""
    if not path.is_file():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


load_dotenv(ENV_PATH)

HOST = os.environ.get("WIKI_HOST", "127.0.0.1")  # Passer à 0.0.0.0 sur le NUC
PORT = int(os.environ.get("WIKI_PORT", "8080"))
AUTH_TOKEN = os.environ.get("WIKI_TOKEN", "devwiki-local")
PASSWORD_HASH = os.environ.get("WIKI_PASSWORD_HASH", "").strip()
SECURE_COOKIE = os.environ.get("WIKI_SECURE_COOKIE", "").strip().lower() in {"1", "true", "yes"}

SESSION_COOKIE = "devwiki_session"
SESSION_TTL_SEC = 30 * 24 * 3600  # 30 jours
PBKDF2_ITERS = 600_000
MAX_LOGIN_ATTEMPTS = 5
LOGIN_WINDOW_SEC = 300  # 5 minutes

MAX_PAYLOAD_DEFAULT = 128 * 1024       # 128 Ko pour les routes courantes
MAX_PAYLOAD_IMPORT = 2 * 1024 * 1024   # 2 Mo max pour l'import de lots de fiches
MAX_BACKUPS = 10

ALLOWED_LANGS = {"html", "css", "js", "python", "json"}
HEX_RE = re.compile(r"^#[0-9A-Fa-f]{6}$")
ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{1,78}$")
BACKUP_NAME_RE = re.compile(r"^fiches-[0-9A-Za-z_-]{6,64}\.json$")

CSP_HEADER = (
    "default-src 'self'; "
    "script-src 'self' 'unsafe-inline'; "
    "style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data:; "
    "media-src 'self' data:; "
    "font-src 'self'; "
    "connect-src 'self'; "
    "frame-ancestors 'none'; "
    "base-uri 'self'; "
    "form-action 'self'"
)

# Liste blanche stricte des scripts exécutables depuis l'interface web
SCRIPT_WHITELIST = {
    "generate_fiches": {"file": "generate_fiches.py", "mode": "count", "max_count": 50},
    "generate_nuit": {"file": "generate_nuit.py", "mode": "count", "max_count": 200},
    "clean_fiches": {"file": "clean_fiches.py", "mode": "apply_flag", "flag": "--apply"},
    "clean_nuit": {
        "file": "clean_fiches.py",
        "mode": "apply_flag",
        "flag": "--apply",
        "extra_args": ["--file", "data/fiches_nuit.json"],
    },
    "audit_fiches": {
        "file": "clean_fiches.py",
        "mode": "fixed",
        "extra_args": ["--audit"],
    },
    "audit_nuit": {"file": "audit_nuit.py", "mode": "apply_flag", "flag": "--merge"},
}

DEFAULT_COLORS = [
    {"id": "default-terracotta", "name": "Terracotta", "hex": "#C45B3B", "locked": True}
]

DEFAULT_USER_DATA = {
    "theme": "light",
    "activeAccent": "#C45B3B",
    "favorites": [],
    "notes": {},
    "lmStudioUrl": "http://localhost:1235/v1/chat/completions",
    "mobileCols": 2,
}

# Verrous et états en mémoire
WRITE_LOCK = threading.Lock()
CACHE_LOCK = threading.Lock()
SCRIPT_LOCK = threading.Lock()

cache_state = {
    "mtime": 0.0,
    "index": [],
    "by_id": {},
    "raw_list": [],
}

script_state = {
    "running": False,
    "script_id": None,
    "process": None,
    "return_code": None,
    "started_at": None,
    "finished_at": None,
    "lines": deque(maxlen=1500),
    "seq": 0,
}

AUTH_LOCK = threading.Lock()
sessions_cache: dict[str, dict] = {}
login_attempts: dict[str, list[float]] = {}


def build_session_cookie(value: str, max_age: int) -> str:
    """Construit l'en-tête Set-Cookie (ajoute Secure si WIKI_SECURE_COOKIE=true)."""
    parts = [
        f"{SESSION_COOKIE}={value}",
        "HttpOnly",
        "SameSite=Strict",
        "Path=/",
        f"Max-Age={max_age}",
    ]
    if SECURE_COOKIE:
        parts.append("Secure")
    return "; ".join(parts)


def hash_password(password: str) -> str:
    """Hache un mot de passe en PBKDF2-HMAC-SHA256 avec sel aléatoire."""
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), PBKDF2_ITERS)
    return f"pbkdf2_sha256${PBKDF2_ITERS}${salt}${dk.hex()}"


def verify_password(password: str, stored: str) -> bool:
    """Vérifie un mot de passe en temps constant."""
    try:
        algo, iters_str, salt, expected_hex = stored.split("$", 3)
        if algo != "pbkdf2_sha256":
            return False
        dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), int(iters_str))
        return secrets.compare_digest(dk.hex(), expected_hex)
    except (ValueError, TypeError):
        return False


def cli_set_password() -> None:
    """Assistant terminal pour définir ou changer le mot de passe dans .env."""
    pwd1 = getpass.getpass("Nouveau mot de passe (min 6 car.) : ")
    if len(pwd1) < 6:
        print("[ERREUR] Mot de passe trop court (minimum 6 caractères).")
        sys.exit(1)
    pwd2 = getpass.getpass("Confirme le mot de passe : ")
    if not secrets.compare_digest(pwd1, pwd2):
        print("[ERREUR] Les mots de passe ne correspondent pas.")
        sys.exit(1)

    hashed = hash_password(pwd1)
    lines = ENV_PATH.read_text(encoding="utf-8").splitlines() if ENV_PATH.exists() else []
    updated = False
    new_lines = []
    for line in lines:
        if line.strip().startswith("WIKI_PASSWORD_HASH="):
            new_lines.append(f"WIKI_PASSWORD_HASH={hashed}")
            updated = True
        else:
            new_lines.append(line)
    if not updated:
        new_lines.append(f"WIKI_PASSWORD_HASH={hashed}")

    tmp = ENV_PATH.with_suffix(".env.tmp")
    tmp.write_text("\n".join(new_lines) + "\n", encoding="utf-8")
    os.replace(tmp, ENV_PATH)
    print(f"[OK] Mot de passe haché enregistré dans {ENV_PATH} (ignoré par Git).")


def load_sessions() -> None:
    """Charge les sessions actives non expirées depuis data/sessions.json."""
    now = time.time()
    raw = read_json(SESSIONS_PATH, {})
    if not isinstance(raw, dict):
        return
    with AUTH_LOCK:
        sessions_cache.clear()
        for k, v in raw.items():
            if isinstance(v, dict) and float(v.get("exp", 0)) > now:
                sessions_cache[k] = v


def save_sessions() -> None:
    atomic_write_json(SESSIONS_PATH, sessions_cache)


def create_session() -> tuple[str, str]:
    raw_token = secrets.token_urlsafe(32)
    token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
    csrf_token = secrets.token_urlsafe(24)
    now = time.time()
    with AUTH_LOCK:
        for k in [k for k, v in sessions_cache.items() if float(v.get("exp", 0)) <= now]:
            del sessions_cache[k]
        sessions_cache[token_hash] = {"csrf": csrf_token, "exp": now + SESSION_TTL_SEC}
        save_sessions()
    return raw_token, csrf_token


def get_session_by_cookie(cookie_header: str) -> tuple[str | None, dict | None]:
    if not cookie_header:
        return None, None
    jar = SimpleCookie()
    try:
        jar.load(cookie_header)
    except Exception:
        return None, None
    morsel = jar.get(SESSION_COOKIE)
    if not morsel or not morsel.value:
        return None, None
    token_hash = hashlib.sha256(morsel.value.encode("utf-8")).hexdigest()
    now = time.time()
    with AUTH_LOCK:
        sess = sessions_cache.get(token_hash)
        if not sess or float(sess.get("exp", 0)) <= now:
            if token_hash in sessions_cache:
                del sessions_cache[token_hash]
                save_sessions()
            return None, None
        return token_hash, sess


def delete_session(token_hash: str | None) -> None:
    if not token_hash:
        return
    with AUTH_LOCK:
        if token_hash in sessions_cache:
            del sessions_cache[token_hash]
            save_sessions()


def is_rate_limited(ip: str) -> bool:
    now = time.time()
    with AUTH_LOCK:
        recent = [t for t in login_attempts.get(ip, []) if now - t < LOGIN_WINDOW_SEC]
        login_attempts[ip] = recent
        return len(recent) >= MAX_LOGIN_ATTEMPTS


def record_failed_login(ip: str) -> None:
    now = time.time()
    with AUTH_LOCK:
        recent = [t for t in login_attempts.get(ip, []) if now - t < LOGIN_WINDOW_SEC]
        recent.append(now)
        login_attempts[ip] = recent


# =========================================================================
# UTILITAIRES FICHIERS, PROMPTS INITIAUX & CACHE RAM
# =========================================================================
def atomic_write_json(path: Path, data) -> None:
    """Écriture JSON atomique (fichier temporaire puis os.replace)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    tmp_path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp_path, path)


def read_json(path: Path, fallback):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return fallback


def build_initial_prompts() -> list[dict]:
    """Importe intelligemment prompt.txt et ajoute des prompts dev prêts à l'emploi."""
    gen_content = ""
    if PROMPT_TXT_PATH.exists():
        raw_lines = PROMPT_TXT_PATH.read_text(encoding="utf-8").splitlines()
        cleaned_lines = [
            line for line in raw_lines
            if not line.strip().startswith(("py -c ", "py server.py", "python server.py"))
        ]
        gen_content = "\n".join(cleaned_lines).strip()
        gen_content = gen_content.replace("[COLLE ICI LA SORTIE DE LA COMMANDE PYTHON]", "{{EXISTING_IDS}}")
        gen_content = gen_content.replace("exactement 20 nouvelles fiches", "exactement {{COUNT}} nouvelles fiches")
        gen_content = gen_content.replace("Les 20 `id` créés", "Les {{COUNT}} `id` créés")
        if "**Thèmes prioritaires pour ce lot :**" in gen_content and "{{THEMES}}" not in gen_content:
            gen_content = gen_content.replace(
                "**Thèmes prioritaires pour ce lot :**",
                "**Thèmes prioritaires pour ce lot :** {{THEMES}}",
            )

    if not gen_content:
        gen_content = (
            "Tu es un générateur technique de fiches JSON pour dev-wiki (HTML, CSS, JS, Python, JSON).\n"
            "Stack : 100 % natif, variables en anglais, commentaires en français.\n"
            "IDs déjà existants à exclure : {{EXISTING_IDS}}\n"
            "Mission : exactement {{COUNT}} nouvelles fiches.\n"
            "Thèmes prioritaires : {{THEMES}}\n"
            "Réponds uniquement avec un tableau JSON valide."
        )

    return [
        {
            "id": "prompt-gen-fiches",
            "title": "Générer un lot de fiches dev-wiki (prompt.txt)",
            "category": "dev-wiki",
            "description": "Injecte automatiquement les IDs existants ({{EXISTING_IDS}}), le nombre ({{COUNT}}) et tes thèmes ({{THEMES}}).",
            "content": gen_content,
            "locked": True,
        },
        {
            "id": "prompt-audit-fiche",
            "title": "Auditer et corriger une fiche JSON",
            "category": "dev-wiki",
            "description": "Vérifie la syntaxe, la sécurité, la palette #F7F4EF/#EFEAE1/#22211F/#C45B3B et la qualité du code.",
            "content": (
                "Audite la fiche JSON dev-wiki ci-dessous selon ces critères stricts :\n"
                "1. Code 100 % natif (zéro framework/librairie externe), variables en anglais, commentaires en français.\n"
                "2. Syntaxe irréprochable et bonnes pratiques sécurité/accessibilité.\n"
                "3. Si HTML/CSS : previewHtml autonome sans <script> ni URL externe, palette #F7F4EF, #EFEAE1, #22211F, #C45B3B.\n"
                "4. Si JS/Python/JSON : previewHtml doit être \"\".\n"
                "5. Intents en français naturel, minuscules, sans point d'interrogation.\n\n"
                "Renvoie uniquement l'objet JSON corrigé, prêt à coller :\n"
                "[COLLE LA FICHE ICI]"
            ),
            "locked": False,
        },
        {
            "id": "prompt-code-review-secu",
            "title": "Revue de code natif & cybersécurité",
            "category": "Sécurité",
            "description": "Audit rapide XSS, injection, permissions, effets de bord et lisibilité.",
            "content": (
                "Fais une revue critique (directe, sans blabla) du code ci-dessous.\n"
                "Stack : natif sans framework. Focus :\n"
                "- Failles de sécurité (XSS, injection, SSRF, path traversal, droits, données sensibles).\n"
                "- Bugs subtils, fuites mémoire et effets de bord.\n"
                "- Simplifications possibles sans ajouter de dépendances.\n\n"
                "Code à auditer :\n"
                "```\n[COLLE LE CODE ICI]\n```"
            ),
            "locked": False,
        },
        {
            "id": "prompt-refactor-natif",
            "title": "Refactoring propre & zéro dépendance",
            "category": "Dev",
            "description": "Nettoie et restructure un script HTML/CSS/JS ou Python en gardant les variables en anglais et commentaires en français.",
            "content": (
                "Refactorise le code ci-dessous pour le rendre plus clair, modulaire et performant :\n"
                "- 100 % natif (aucune librairie externe).\n"
                "- Noms de variables et fonctions en anglais, commentaires concis en français.\n"
                "- Conserve exactement le comportement fonctionnel actuel.\n"
                "- Liste en 3 lignes max les changements effectués.\n\n"
                "Code source :\n"
                "```\n[COLLE LE CODE ICI]\n```"
            ),
            "locked": False,
        },
    ]


def ensure_data_files() -> None:
    """Initialise les dossiers et fichiers JSON requis au démarrage."""
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    BACKUPS_DIR.mkdir(parents=True, exist_ok=True)
    download_fonts.ensure_fonts_css()

    if not FICHES_PATH.exists():
        atomic_write_json(FICHES_PATH, [])
    if not COLORS_PATH.exists():
        atomic_write_json(COLORS_PATH, DEFAULT_COLORS)
    if not USER_DATA_PATH.exists():
        atomic_write_json(USER_DATA_PATH, DEFAULT_USER_DATA)
    if not PROMPTS_PATH.exists():
        atomic_write_json(PROMPTS_PATH, build_initial_prompts())


def refresh_fiches_cache(force: bool = False) -> None:
    """Recharge data/fiches.json en RAM uniquement si le fichier a changé sur disque."""
    if not FICHES_PATH.exists():
        return
    try:
        current_mtime = FICHES_PATH.stat().st_mtime
    except OSError:
        return

    if not force and current_mtime == cache_state["mtime"]:
        return

    with CACHE_LOCK:
        try:
            current_mtime = FICHES_PATH.stat().st_mtime
        except OSError:
            return
        if not force and current_mtime == cache_state["mtime"]:
            return

        raw_fiches = read_json(FICHES_PATH, [])
        if not isinstance(raw_fiches, list):
            raw_fiches = []

        new_index = []
        new_by_id = {}
        for item in raw_fiches:
            if not isinstance(item, dict):
                continue
            fid = str(item.get("id", "")).strip()
            if not fid:
                continue
            new_by_id[fid] = item
            new_index.append({
                "id": fid,
                "lang": str(item.get("lang", "")).lower(),
                "title": str(item.get("title", "")),
                "intents": item.get("intents", []) if isinstance(item.get("intents"), list) else [],
                "summary": str(item.get("summary", "")),
                "hasPreview": bool(str(item.get("previewHtml", "")).strip()),
            })

        cache_state["raw_list"] = raw_fiches
        cache_state["index"] = new_index
        cache_state["by_id"] = new_by_id
        cache_state["mtime"] = current_mtime


def sanitize_card(raw: dict) -> dict:
    """Valide et normalise une fiche avant écriture dans fiches.json."""
    if not isinstance(raw, dict):
        raise ValueError("Format de fiche invalide.")

    lang = str(raw.get("lang", "")).strip().lower()
    if lang not in ALLOWED_LANGS:
        raise ValueError(f"Langage invalide : '{lang}' (attendu : html, css, js, python, json).")

    title = str(raw.get("title", "")).strip()[:160]
    summary = str(raw.get("summary", "")).strip()[:600]
    code = str(raw.get("code", "")).strip()
    preview_html = str(raw.get("previewHtml", "")).strip()

    raw_intents = raw.get("intents", [])
    if isinstance(raw_intents, str):
        intents = [s.strip() for s in raw_intents.split(",") if s.strip()]
    elif isinstance(raw_intents, list):
        intents = [str(s).strip() for s in raw_intents if str(s).strip()]
    else:
        intents = []
    intents = [s[:120] for s in intents[:10]]

    if not title or not summary or not code or not intents:
        raise ValueError(f"Fiche incomplète ('{title or 'sans titre'}') : titre, intentions, résumé et code requis.")

    # Nettoie ou génère un ID propre
    raw_id = str(raw.get("id", "")).strip().lower()
    if raw_id:
        clean_id = re.sub(r"[^a-z0-9_-]+", "-", raw_id).strip("-")[:78]
    else:
        prefix = "py" if lang == "python" else lang
        slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:40]
        clean_id = f"{prefix}-{slug}-{secrets.token_hex(2)}"

    if not clean_id:
        clean_id = f"{lang}-{secrets.token_hex(4)}"

    if lang in {"js", "python", "json"}:
        preview_html = ""

    return {
        "id": clean_id,
        "lang": lang,
        "title": title,
        "intents": intents,
        "summary": summary,
        "code": code,
        "previewHtml": preview_html,
    }


def sanitize_user_data(data: dict) -> dict:
    """Valide les préférences utilisateur synchronisées entre appareils."""
    if not isinstance(data, dict):
        raise ValueError("Objet user_data invalide.")

    theme = str(data.get("theme", "light")).strip().lower()
    if theme not in {"light", "dark"}:
        theme = "light"

    accent = str(data.get("activeAccent", "#C45B3B")).strip().upper()
    if not HEX_RE.match(accent):
        accent = "#C45B3B"

    favorites = []
    seen = set()
    for fid in data.get("favorites", []):
        if isinstance(fid, str) and fid.strip() and fid not in seen:
            seen.add(fid)
            favorites.append(fid.strip()[:80])
            if len(favorites) >= 500:
                break

    notes = {}
    raw_notes = data.get("notes", {})
    if isinstance(raw_notes, dict):
        for k, v in raw_notes.items():
            if isinstance(k, str) and isinstance(v, str) and k.strip() and v.strip():
                notes[k.strip()[:80]] = v[:3000]

    lm_url = str(data.get("lmStudioUrl", DEFAULT_USER_DATA["lmStudioUrl"])).strip()
    parsed_lm = urlparse(lm_url)
    if parsed_lm.scheme not in {"http", "https"} or not parsed_lm.netloc:
        lm_url = DEFAULT_USER_DATA["lmStudioUrl"]

    mobile_cols = 1 if data.get("mobileCols") == 1 else 2

    return {
        "theme": theme,
        "activeAccent": accent,
        "favorites": favorites,
        "notes": notes,
        "lmStudioUrl": lm_url,
        "mobileCols": mobile_cols,
    }


def list_backups() -> list[dict]:
    """Liste les sauvegardes dans data/backups/ triées de la plus récente à la plus ancienne."""
    BACKUPS_DIR.mkdir(parents=True, exist_ok=True)
    files = []
    for path in BACKUPS_DIR.glob("fiches-*.json"):
        try:
            st = path.stat()
            files.append((st.st_mtime, path, st.st_size))
        except OSError:
            continue
    files.sort(key=lambda item: item[0], reverse=True)
    return [
        {
            "name": path.name,
            "sizeKb": round(size / 1024, 1),
            "createdAt": datetime.fromtimestamp(mtime).strftime("%d/%m/%Y %H:%M:%S"),
        }
        for mtime, path, size in files
    ]


def _create_backup_unlocked(tag: str = "") -> dict:
    """Crée une sauvegarde de fiches.json (doit être appelée sous WRITE_LOCK)."""
    BACKUPS_DIR.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    suffix = f"-{tag}" if tag else ""
    dest = BACKUPS_DIR / f"fiches-{stamp}{suffix}.json"
    shutil.copy2(FICHES_PATH, dest)

    existing = sorted(BACKUPS_DIR.glob("fiches-*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
    for old_file in existing[MAX_BACKUPS:]:
        try:
            old_file.unlink()
        except OSError:
            pass

    st = dest.stat()
    return {
        "name": dest.name,
        "sizeKb": round(st.st_size / 1024, 1),
        "createdAt": datetime.fromtimestamp(st.st_mtime).strftime("%d/%m/%Y %H:%M:%S"),
    }


def create_backup() -> dict:
    """Crée une sauvegarde horodatée de data/fiches.json avec rotation (max 10)."""
    with WRITE_LOCK:
        return _create_backup_unlocked()


def restore_backup(name: str) -> tuple[bool, str, dict | None]:
    """Restaure une sauvegarde de data/backups/ après création d'un instantané de sécurité."""
    clean_name = str(name or "").strip()
    if not BACKUP_NAME_RE.match(clean_name):
        return False, "Nom de sauvegarde invalide.", None

    base_resolved = BACKUPS_DIR.resolve()
    src = (BACKUPS_DIR / clean_name).resolve()
    if not src.is_relative_to(base_resolved) or not src.is_file():
        return False, "Sauvegarde introuvable.", None

    try:
        restored_data = json.loads(src.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return False, "Fichier de sauvegarde illisible ou corrompu.", None

    if not isinstance(restored_data, list) or not all(isinstance(c, dict) for c in restored_data):
        return False, "Structure de sauvegarde invalide (tableau de fiches attendu).", None

    with WRITE_LOCK:
        safety_info = _create_backup_unlocked(tag="pre-restore")
        atomic_write_json(FICHES_PATH, restored_data)

    refresh_fiches_cache(force=True)
    return True, f"Sauvegarde « {clean_name} » restaurée ({len(restored_data)} fiches).", {
        "restored": clean_name,
        "safetyBackup": safety_info,
        "total": len(restored_data),
        "backups": list_backups(),
    }


# =========================================================================
# EXÉCUTION CONTRÔLÉE DES SCRIPTS PYTHON & LOGS EN DIRECT
# =========================================================================
def append_script_log(line: str) -> None:
    script_state["seq"] += 1
    script_state["lines"].append((script_state["seq"], line))


def _stream_process_output(proc: subprocess.Popen, script_id: str) -> None:
    try:
        assert proc.stdout is not None
        for raw_line in proc.stdout:
            with SCRIPT_LOCK:
                append_script_log(raw_line.rstrip("\r\n"))
    except Exception as err:
        with SCRIPT_LOCK:
            append_script_log(f"[ERREUR LECTURE LOGS] {err}")
    finally:
        ret = proc.wait()
        with SCRIPT_LOCK:
            script_state["running"] = False
            script_state["process"] = None
            script_state["return_code"] = ret
            script_state["finished_at"] = datetime.now().strftime("%H:%M:%S")
            append_script_log(f"--- Fin de {script_id} (code {ret}) ---")
        refresh_fiches_cache(force=True)


def start_whitelisted_script(script_id: str, count: int | None, apply_flag: bool, lm_url: str | None) -> tuple[bool, str]:
    spec = SCRIPT_WHITELIST.get(script_id)
    if not spec:
        return False, "Script non autorisé."

    script_path = (BASE_DIR / spec["file"]).resolve()
    if not script_path.is_file() or script_path.parent != BASE_DIR:
        return False, f"Fichier script introuvable : {spec['file']}"

    cmd = [sys.executable, "-u", str(script_path), *spec.get("extra_args", [])]
    if spec["mode"] == "count":
        safe_count = max(1, min(int(count or 10), spec["max_count"]))
        cmd.append(str(safe_count))
    elif spec["mode"] == "apply_flag" and apply_flag:
        cmd.append(spec["flag"])

    env = os.environ.copy()
    env["PYTHONIOENCODING"] = "utf-8"
    if lm_url:
        parsed = urlparse(lm_url.strip())
        if parsed.scheme in {"http", "https"} and parsed.netloc:
            env["LM_STUDIO_URL"] = lm_url.strip()

    with SCRIPT_LOCK:
        if script_state["running"]:
            return False, f"Un script est déjà en cours ({script_state['script_id']})."

        script_state["lines"].clear()
        script_state["running"] = True
        script_state["script_id"] = script_id
        script_state["return_code"] = None
        script_state["started_at"] = datetime.now().strftime("%H:%M:%S")
        script_state["finished_at"] = None

        mode_label = " ".join(cmd[3:]) if len(cmd) > 3 else "défaut (dry-run)"
        append_script_log(f"--- Lancement : {spec['file']} ({mode_label}) ---")

        try:
            proc = subprocess.Popen(
                cmd,
                cwd=str(BASE_DIR),
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                env=env,
            )
            script_state["process"] = proc
        except OSError as err:
            script_state["running"] = False
            script_state["return_code"] = -1
            append_script_log(f"[ERREUR LANCEMENT] {err}")
            return False, f"Impossible de lancer le script : {err}"

    thread = threading.Thread(target=_stream_process_output, args=(proc, script_id), daemon=True)
    thread.start()
    return True, f"Script {script_id} lancé."


def stop_running_script() -> tuple[bool, str]:
    with SCRIPT_LOCK:
        proc = script_state["process"]
        if not script_state["running"] or proc is None:
            return False, "Aucun script en cours d'exécution."
        append_script_log("[STOP] Demande d'arrêt reçue...")
        try:
            proc.terminate()
        except OSError:
            pass
    return True, "Signal d'arrêt envoyé."


# =========================================================================
# SYNCHRONISATION GITHUB (GIT STATUS / COMMIT / PUSH SÉCURISÉS)
# =========================================================================
GIT_FORBIDDEN_EXACT = {".env", "data/sessions.json"}


def is_forbidden_git_path(rel_path: str) -> bool:
    """Bloque les fichiers sensibles ou temporaires avant tout git add."""
    clean = rel_path.strip().strip('"').replace("\\", "/")
    if " -> " in clean:
        clean = clean.split(" -> ", 1)[1].strip().strip('"')
    name = clean.rsplit("/", 1)[-1]
    return (
        clean in GIT_FORBIDDEN_EXACT
        or name == ".env"
        or name.startswith(".env.")
        or clean.startswith("data/backups/")
        or clean.endswith((".bak", ".tmp"))
    )


def _run_git(args: list[str], timeout: int = 25) -> subprocess.CompletedProcess:
    """Exécute une commande git sans shell et sans prompt interactif."""
    env = os.environ.copy()
    env["GIT_TERMINAL_PROMPT"] = "0"
    return subprocess.run(
        ["git", *args],
        cwd=str(BASE_DIR),
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        env=env,
    )


def git_get_status() -> dict:
    try:
        res = _run_git(["status", "--short", "--branch", "-uall"], timeout=10)
    except (OSError, subprocess.TimeoutExpired) as err:
        return {"ok": False, "output": f"Erreur git : {err}", "hasChanges": False, "changedCount": 0}
    lines = [line for line in res.stdout.splitlines() if line.strip()]
    changed = [line for line in lines if not line.startswith("##")]
    return {
        "ok": res.returncode == 0,
        "output": "\n".join(lines) if lines else "Dépôt propre (aucune modification).",
        "hasChanges": len(changed) > 0,
        "changedCount": len(changed),
    }


def git_commit_and_push(raw_message: str) -> tuple[bool, str]:
    message = re.sub(r"[\r\n\t]+", " ", str(raw_message or "")).strip()[:120]
    if not message:
        message = f"chore: mise a jour dev-wiki ({datetime.now().strftime('%d/%m/%Y %H:%M')})"

    try:
        with WRITE_LOCK:
            status_res = _run_git(["status", "--porcelain", "-uall"], timeout=10)
            if status_res.returncode != 0:
                return False, status_res.stderr.strip() or "Impossible de lire git status."
            if not status_res.stdout.strip():
                return False, "Aucune modification à commiter."

            # Garde-fou : refuse si un fichier secret, backup ou temporaire est détecté
            for line in status_res.stdout.splitlines():
                rel_path = line[3:].strip()
                if is_forbidden_git_path(rel_path):
                    return False, f"Sécurité : '{rel_path}' détecté dans git status. Vérifie .gitignore."

            add_res = _run_git(["add", "-A"], timeout=15)
            if add_res.returncode != 0:
                return False, add_res.stderr.strip() or "Échec git add."

            commit_res = _run_git(["commit", "-m", message], timeout=15)
            if commit_res.returncode != 0:
                out = (commit_res.stdout + "\n" + commit_res.stderr).strip()
                return False, out or "Échec git commit."

            push_res = _run_git(["push"], timeout=25)
            out = (push_res.stdout + "\n" + push_res.stderr).strip()
            if push_res.returncode != 0:
                return False, f"Commit créé localement, mais git push refusé :\n{out}"

            return True, f"Commit & Push réussis (« {message} »).\n{out}".strip()
    except subprocess.TimeoutExpired:
        return False, "Délai dépassé (25 s) : vérifie ta connexion ou tes identifiants Git."
    except OSError as err:
        return False, f"Git introuvable : {err}"


# =========================================================================
# SERVEUR HTTP MULTI-THREAD
# =========================================================================
class WikiHandler(BaseHTTPRequestHandler):
    def log_message(self, format_str, *args):
        now = datetime.now().strftime("%H:%M:%S")
        print(f"[{now}] {self.address_string()} - {format_str % args}")

    def send_bytes(self, status: int, content_type: str, body: bytes, cache_control: str, extra_headers: dict | None = None):
        try:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", cache_control)
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Frame-Options", "DENY")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Content-Security-Policy", CSP_HEADER)
            if extra_headers:
                for k, v in extra_headers.items():
                    self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def send_json(self, status: int, payload) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_bytes(status, "application/json; charset=utf-8", body, "no-store")

    def read_json_body(self, max_bytes: int = MAX_PAYLOAD_DEFAULT):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return None, "En-tête Content-Length invalide."
        if length <= 0 or length > max_bytes:
            return None, f"Taille de requête invalide (max {max_bytes // 1024} Ko)."
        raw = self.rfile.read(length)
        try:
            return json.loads(raw.decode("utf-8")), None
        except (UnicodeDecodeError, json.JSONDecodeError):
            return None, "JSON invalide."

    def require_read_auth(self, is_api: bool) -> bool:
        if not PASSWORD_HASH:
            return True
        _, sess = get_session_by_cookie(self.headers.get("Cookie", ""))
        if sess:
            return True
        if is_api:
            self.send_json(401, {"error": "Session expirée. Reconnecte-toi."})
        else:
            self.send_response(302)
            self.send_header("Location", "/login")
            self.end_headers()
        return False

    def check_auth(self) -> bool:
        if PASSWORD_HASH:
            _, sess = get_session_by_cookie(self.headers.get("Cookie", ""))
            csrf = self.headers.get("X-CSRF-Token", "")
            if not sess or not secrets.compare_digest(csrf, str(sess.get("csrf", ""))):
                self.send_json(401, {"error": "Session expirée ou jeton CSRF invalide."})
                return False
            return True
        token = self.headers.get("X-Auth-Token", "")
        if not secrets.compare_digest(token, AUTH_TOKEN):
            self.send_json(401, {"error": "Token invalide ou manquant."})
            return False
        return True

    def serve_static(self, req_path: str) -> None:
        """Sert strictement les fichiers autorisés dans public/."""
        rel = "index.html" if req_path == "/" else req_path.lstrip("/")
        root_allowed = {
            "index.html",
            "login.html",
            "style.css",
            "app.js",
            "sw.js",
            "fonts.css",
            "manifest.json",
            "icon.svg",
        }
        is_allowed = (
            rel in root_allowed
            or (rel.startswith("js/") and rel.endswith(".js") and rel.count("/") == 1)
            or (rel.startswith("fonts/") and rel.endswith(".woff2") and rel.count("/") == 1)
        )
        if not is_allowed:
            return self.send_json(403, {"error": "Accès refusé."})

        target = (PUBLIC_DIR / rel).resolve()
        if not target.is_relative_to(PUBLIC_DIR.resolve()) or not target.is_file():
            return self.send_json(404, {"error": "Fichier introuvable."})

        ext = target.suffix.lower()
        mime_map = {
            ".html": "text/html; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".js": "application/javascript; charset=utf-8",
            ".json": "application/manifest+json; charset=utf-8",
            ".svg": "image/svg+xml",
            ".woff2": "font/woff2",
        }
        content_type = mime_map.get(ext) or mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        cache_ctrl = "public, max-age=604800" if ext == ".woff2" else "no-cache"

        try:
            data = target.read_bytes()
        except OSError:
            return self.send_json(500, {"error": "Erreur de lecture fichier."})

        self.send_bytes(200, content_type, data, cache_ctrl)

    # ---------------------------------------------------------------------
    # GET
    # ---------------------------------------------------------------------
    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/login":
            return self.serve_static("/login.html")

        if path == "/api/auth/me":
            _, sess = get_session_by_cookie(self.headers.get("Cookie", ""))
            return self.send_json(200, {
                "authEnabled": bool(PASSWORD_HASH),
                "authenticated": (not PASSWORD_HASH) or bool(sess),
                "csrfToken": sess["csrf"] if sess else "",
            })

        public_assets = {"/style.css", "/fonts.css", "/icon.svg", "/manifest.json"}
        is_public = path in public_assets or (path.startswith("/fonts/") and path.endswith(".woff2"))
        if not is_public and not self.require_read_auth(is_api=path.startswith("/api/")):
            return

        if path == "/api/index":
            refresh_fiches_cache()
            return self.send_json(200, cache_state["index"])

        if path == "/api/fiche":
            refresh_fiches_cache()
            fid = parse_qs(parsed.query).get("id", [""])[0]
            fiche = cache_state["by_id"].get(fid)
            if not fiche:
                return self.send_json(404, {"error": "Fiche introuvable."})
            return self.send_json(200, fiche)

        if path == "/api/export":
            refresh_fiches_cache()
            body = json.dumps(cache_state["raw_list"], ensure_ascii=False, indent=2).encode("utf-8")
            date_str = datetime.now().strftime("%Y-%m-%d")
            return self.send_bytes(
                200,
                "application/json; charset=utf-8",
                body,
                "no-store",
                extra_headers={"Content-Disposition": f'attachment; filename="fiches-dev-wiki-{date_str}.json"'},
            )

        if path == "/api/stats":
            refresh_fiches_cache()
            by_lang = Counter(item["lang"] for item in cache_state["index"])
            with_preview = sum(1 for item in cache_state["index"] if item["hasPreview"])
            nuit_data = read_json(FICHES_NUIT_PATH, [])
            nuit_count = len(nuit_data) if isinstance(nuit_data, list) else 0
            return self.send_json(200, {
                "total": len(cache_state["index"]),
                "byLang": dict(by_lang),
                "withPreview": with_preview,
                "nuitCount": nuit_count,
                "backupsCount": len(list_backups()),
                "fontsCount": len(download_fonts.list_installed_fonts()),
                "scriptRunning": script_state["running"],
            })

        if path == "/api/colors":
            return self.send_json(200, read_json(COLORS_PATH, DEFAULT_COLORS))

        if path == "/api/user-data":
            raw = read_json(USER_DATA_PATH, DEFAULT_USER_DATA)
            merged = {**DEFAULT_USER_DATA, **(raw if isinstance(raw, dict) else {})}
            return self.send_json(200, merged)

        if path == "/api/prompts":
            return self.send_json(200, read_json(PROMPTS_PATH, []))

        if path == "/api/backups":
            return self.send_json(200, list_backups())

        if path == "/api/fonts":
            return self.send_json(200, download_fonts.list_installed_fonts())

        if path == "/api/git/status":
            return self.send_json(200, git_get_status())

        if path == "/api/scripts/status":
            since_raw = parse_qs(parsed.query).get("since", ["0"])[0]
            since = int(since_raw) if since_raw.isdigit() else 0
            with SCRIPT_LOCK:
                new_lines = [text for seq, text in script_state["lines"] if seq > since]
                payload = {
                    "running": script_state["running"],
                    "scriptId": script_state["script_id"],
                    "returnCode": script_state["return_code"],
                    "startedAt": script_state["started_at"],
                    "finishedAt": script_state["finished_at"],
                    "nextOffset": script_state["seq"],
                    "lines": new_lines,
                }
            return self.send_json(200, payload)

        return self.serve_static(path)

    # ---------------------------------------------------------------------
    # POST (toutes les écritures / exécutions exigent CSRF ou X-Auth-Token)
    # ---------------------------------------------------------------------
    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/auth/login":
            client_ip = self.client_address[0]
            if is_rate_limited(client_ip):
                return self.send_json(429, {"error": "Trop de tentatives. Réessaie dans 5 minutes."})
            body, err = self.read_json_body(max_bytes=4096)
            if err or not isinstance(body, dict):
                return self.send_json(400, {"error": "Requête invalide."})
            pwd = str(body.get("password", ""))
            if not PASSWORD_HASH or not verify_password(pwd, PASSWORD_HASH):
                record_failed_login(client_ip)
                return self.send_json(401, {"error": "Mot de passe incorrect."})
            raw_token, csrf = create_session()
            cookie = build_session_cookie(raw_token, SESSION_TTL_SEC)
            payload = json.dumps({"ok": True, "csrfToken": csrf}).encode("utf-8")
            return self.send_bytes(200, "application/json; charset=utf-8", payload, "no-store", {"Set-Cookie": cookie})

        if path == "/api/auth/logout":
            if PASSWORD_HASH:
                token_hash, sess = get_session_by_cookie(self.headers.get("Cookie", ""))
                csrf = self.headers.get("X-CSRF-Token", "")
                if not sess or not secrets.compare_digest(csrf, str(sess.get("csrf", ""))):
                    return self.send_json(401, {"error": "Session expirée ou jeton CSRF invalide."})
                delete_session(token_hash)
            cookie = build_session_cookie("", 0)
            payload = json.dumps({"ok": True}).encode("utf-8")
            return self.send_bytes(200, "application/json; charset=utf-8", payload, "no-store", {"Set-Cookie": cookie})

        if not self.check_auth():
            return

        if path == "/api/auth/check":
            return self.send_json(200, {"ok": True})

        if path == "/api/backups/create":
            info = create_backup()
            return self.send_json(200, {"ok": True, "backup": info, "backups": list_backups()})

        if path == "/api/scripts/stop":
            ok, msg = stop_running_script()
            return self.send_json(200 if ok else 400, {"ok": ok, "message": msg})

        max_bytes = MAX_PAYLOAD_IMPORT if path == "/api/cards/add" else MAX_PAYLOAD_DEFAULT
        data, err = self.read_json_body(max_bytes=max_bytes)
        if err:
            return self.send_json(400, {"error": err})

        # --- Restauration d'une sauvegarde ---
        if path == "/api/backups/restore":
            name = str(data.get("name", "")).strip() if isinstance(data, dict) else ""
            ok, msg, details = restore_backup(name)
            if not ok:
                return self.send_json(400, {"ok": False, "error": msg})
            return self.send_json(200, {"ok": True, "message": msg, **(details or {})})

        # --- Ajout d'une ou plusieurs fiches ---
        if path == "/api/cards/add":
            items = data if isinstance(data, list) else [data]
            if not items or len(items) > 500:
                return self.send_json(400, {"error": "Lot vide ou trop volumineux (max 500 fiches)."})
            try:
                sanitized = [sanitize_card(item) for item in items]
            except ValueError as exc:
                return self.send_json(400, {"error": str(exc)})

            with WRITE_LOCK:
                refresh_fiches_cache(force=True)
                current = list(cache_state["raw_list"])
                existing_ids = {str(c.get("id", "")) for c in current}
                added = 0
                skipped = 0
                for card in sanitized:
                    if card["id"] in existing_ids:
                        skipped += 1
                        continue
                    current.append(card)
                    existing_ids.add(card["id"])
                    added += 1
                atomic_write_json(FICHES_PATH, current)
            refresh_fiches_cache(force=True)
            return self.send_json(200, {"ok": True, "added": added, "skipped": skipped, "total": len(current)})

        # --- Mise à jour d'une fiche existante ---
        if path == "/api/fiche/update":
            try:
                updated = sanitize_card(data)
            except ValueError as exc:
                return self.send_json(400, {"error": str(exc)})

            with WRITE_LOCK:
                refresh_fiches_cache(force=True)
                current = list(cache_state["raw_list"])
                found = False
                for idx, item in enumerate(current):
                    if str(item.get("id", "")) == updated["id"]:
                        current[idx] = updated
                        found = True
                        break
                if not found:
                    return self.send_json(404, {"error": "Fiche introuvable."})
                atomic_write_json(FICHES_PATH, current)
            refresh_fiches_cache(force=True)
            return self.send_json(200, {"ok": True, "fiche": updated})

        # --- Suppression d'une fiche ---
        if path == "/api/fiche/delete":
            fid = str(data.get("id", "")).strip() if isinstance(data, dict) else ""
            if not fid:
                return self.send_json(400, {"error": "ID de fiche requis."})

            with WRITE_LOCK:
                refresh_fiches_cache(force=True)
                current = list(cache_state["raw_list"])
                new_list = [c for c in current if str(c.get("id", "")) != fid]
                if len(new_list) == len(current):
                    return self.send_json(404, {"error": "Fiche introuvable."})
                atomic_write_json(FICHES_PATH, new_list)
            refresh_fiches_cache(force=True)
            return self.send_json(200, {"ok": True, "total": len(new_list)})

        # --- Couleurs favorites ---
        if path == "/api/colors":
            if not isinstance(data, list) or len(data) > 120:
                return self.send_json(400, {"error": "Liste de couleurs invalide."})
            cleaned = []
            for item in data:
                if not isinstance(item, dict):
                    continue
                hex_val = str(item.get("hex", "")).strip().upper()
                name = str(item.get("name", "")).strip()[:40]
                cid = str(item.get("id", "")).strip()[:50]
                if not HEX_RE.match(hex_val) or not name or not cid:
                    return self.send_json(400, {"error": "Format de couleur invalide."})
                cleaned.append({
                    "id": cid,
                    "name": name,
                    "hex": hex_val,
                    "locked": bool(item.get("locked", False)),
                })
            with WRITE_LOCK:
                atomic_write_json(COLORS_PATH, cleaned)
            return self.send_json(200, {"ok": True, "colors": cleaned})

        # --- Données utilisateur synchronisées ---
        if path == "/api/user-data":
            try:
                payload = sanitize_user_data(data)
            except ValueError as exc:
                return self.send_json(400, {"error": str(exc)})
            with WRITE_LOCK:
                atomic_write_json(USER_DATA_PATH, payload)
            return self.send_json(200, {"ok": True, "userData": payload})

        # --- Prompts personnalisés ---
        if path == "/api/prompts":
            if not isinstance(data, list) or len(data) > 100:
                return self.send_json(400, {"error": "Liste de prompts invalide."})
            cleaned = []
            for item in data:
                if not isinstance(item, dict):
                    continue
                pid = str(item.get("id", "")).strip()[:60]
                title = str(item.get("title", "")).strip()[:100]
                category = str(item.get("category", "Général")).strip()[:40] or "Général"
                description = str(item.get("description", "")).strip()[:240]
                content = str(item.get("content", "")).strip()[:25000]
                if not pid or not title or not content:
                    return self.send_json(400, {"error": "Chaque prompt doit avoir un id, un titre et un contenu."})
                cleaned.append({
                    "id": pid,
                    "title": title,
                    "category": category,
                    "description": description,
                    "content": content,
                    "locked": bool(item.get("locked", False)),
                })
            with WRITE_LOCK:
                atomic_write_json(PROMPTS_PATH, cleaned)
            return self.send_json(200, {"ok": True, "prompts": cleaned})

        # --- Installation d'une police Google Fonts en local ---
        if path == "/api/fonts/install":
            if not isinstance(data, dict):
                return self.send_json(400, {"error": "Payload police invalide."})
            query = str(data.get("query", "")).strip()
            raw_weights = data.get("weights", [400, 600, 700])
            if isinstance(raw_weights, str):
                weights = [int(w.strip()) for w in raw_weights.split(",") if w.strip().isdigit()]
            elif isinstance(raw_weights, list):
                weights = [int(w) for w in raw_weights if str(w).isdigit()]
            else:
                weights = [400, 600, 700]

            try:
                with WRITE_LOCK:
                    installed = download_fonts.install_google_font(query, weights)
                    all_fonts = download_fonts.list_installed_fonts()
                return self.send_json(200, {"ok": True, "installed": installed, "fonts": all_fonts})
            except Exception as exc:
                return self.send_json(400, {"error": str(exc)})

        # --- Suppression d'une police locale ---
        if path == "/api/fonts/delete":
            slug = str(data.get("slug", "")).strip() if isinstance(data, dict) else ""
            if not ID_RE.match(slug):
                return self.send_json(400, {"error": "Identifiant de police invalide."})
            with WRITE_LOCK:
                removed = download_fonts.delete_font_family(slug)
                all_fonts = download_fonts.list_installed_fonts()
            if not removed:
                return self.send_json(404, {"error": "Police introuvable."})
            return self.send_json(200, {"ok": True, "fonts": all_fonts})

        # --- Lancement d'un script Python autorisé ---
        if path == "/api/scripts/run":
            if not isinstance(data, dict):
                return self.send_json(400, {"error": "Payload script invalide."})
            script_id = str(data.get("scriptId", "")).strip()
            count = data.get("count")
            apply_flag = bool(data.get("apply", False))
            lm_url = str(data.get("lmStudioUrl", "")).strip() or None

            ok, msg = start_whitelisted_script(script_id, count, apply_flag, lm_url)
            return self.send_json(200 if ok else 400, {"ok": ok, "message": msg})

        # --- Commit & Push GitHub ---
        if path == "/api/git/push":
            msg = str(data.get("message", "")) if isinstance(data, dict) else ""
            ok, output = git_commit_and_push(msg)
            return self.send_json(200 if ok else 400, {"ok": ok, "message": output})

        return self.send_json(404, {"error": "Route POST inconnue."})


if __name__ == "__main__":
    if "--set-password" in sys.argv:
        cli_set_password()
        sys.exit(0)

    if HOST != "127.0.0.1" and not PASSWORD_HASH:
        print("[SECURITE] Refus de démarrer sur le réseau sans mot de passe.")
        print("Lance d'abord : py server.py --set-password")
        sys.exit(1)

    ensure_data_files()
    load_sessions()
    refresh_fiches_cache(force=True)
    server = ThreadingHTTPServer((HOST, PORT), WikiHandler)
    auth_info = "protégé par mot de passe" if PASSWORD_HASH else "local sans mot de passe"
    print(f"dev-wiki actif sur http://{HOST}:{PORT} ({len(cache_state['index'])} fiches, {auth_info})")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nArrêt propre du serveur.")
        stop_running_script()
        server.server_close()