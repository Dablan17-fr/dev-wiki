from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote_plus, urlparse
from urllib.request import Request, urlopen

# Chemins du projet
BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
PUBLIC_DIR = BASE_DIR / "public"
FONTS_DIR = PUBLIC_DIR / "fonts"
FONTS_CSS_PATH = PUBLIC_DIR / "fonts.css"
MANIFEST_PATH = DATA_DIR / "fonts_manifest.json"

# Limites de sécurité (anti-SSRF et anti-saturation disque)
ALLOWED_CSS_HOST = "fonts.googleapis.com"
ALLOWED_FONT_HOST = "fonts.gstatic.com"
MAX_WOFF2_BYTES = 2 * 1024 * 1024   # 2 Mo max par fichier .woff2
MAX_TOTAL_BYTES = 10 * 1024 * 1024  # 10 Mo max par installation
HTTP_TIMEOUT = 15

# User-Agent moderne pour que Google Fonts renvoie bien du .woff2
MODERN_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/126.0.0.0 Safari/537.36"
)

# Sous-ensembles conservés par défaut (français + anglais, léger sur disque)
PREFERRED_SUBSETS = {"latin", "latin-ext"}

# Polices par défaut de dev-wiki
DEFAULT_FONTS = [
    ("Playfair Display", [600, 700]),
    ("Poppins", [400, 500, 600]),
]

FAMILY_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 \-]{1,48}$")
FONT_FACE_RE = re.compile(
    r"(?:/\*\s*([a-z0-9_-]+)\s*\*/\s*)?@font-face\s*\{([^}]+)\}",
    re.IGNORECASE,
)


def slugify(text: str) -> str:
    """Transforme un nom de police en identifiant de fichier sûr."""
    cleaned = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return cleaned or "font"


def atomic_write_text(path: Path, content: str) -> None:
    """Écriture atomique pour éviter toute corruption de fichier."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    tmp_path.write_text(content, encoding="utf-8")
    os.replace(tmp_path, path)


def atomic_write_bytes(path: Path, data: bytes) -> None:
    """Écriture binaire atomique."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    tmp_path.write_bytes(data)
    os.replace(tmp_path, path)


def load_manifest() -> dict[str, dict]:
    if not MANIFEST_PATH.exists():
        return {}
    try:
        data = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


def save_manifest(manifest: dict[str, dict]) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    atomic_write_text(MANIFEST_PATH, json.dumps(manifest, indent=2, ensure_ascii=False))


def ensure_fonts_css() -> None:
    """Garantit l'existence de public/fonts.css même avant le premier téléchargement."""
    PUBLIC_DIR.mkdir(parents=True, exist_ok=True)
    FONTS_DIR.mkdir(parents=True, exist_ok=True)
    if not FONTS_CSS_PATH.exists():
        atomic_write_text(FONTS_CSS_PATH, "/* Aucune police locale installée */\n")


def rebuild_fonts_css(manifest: dict[str, dict] | None = None) -> None:
    """Régénère public/fonts.css à partir de toutes les polices installées."""
    if manifest is None:
        manifest = load_manifest()

    blocks = ["/* Généré automatiquement par download_fonts.py — 100 % hors-ligne */"]
    for slug in sorted(manifest.keys()):
        entry = manifest[slug]
        css_chunk = str(entry.get("css", "")).strip()
        if css_chunk:
            blocks.append(f"\n/* === {entry.get('family', slug)} === */\n{css_chunk}")

    content = "\n".join(blocks).strip() + "\n"
    atomic_write_text(FONTS_CSS_PATH, content)


def build_google_css_url(query: str, weights: list[int] | None = None) -> str:
    """Valide un nom de police ou une URL Google Fonts CSS2 (protection anti-SSRF)."""
    raw = query.strip()
    if not raw:
        raise ValueError("Nom de police ou URL Google Fonts requis.")

    # Cas 1 : URL Google Fonts collée directement
    if raw.startswith("http://") or raw.startswith("https://"):
        parsed = urlparse(raw)
        if parsed.scheme != "https" or parsed.netloc != ALLOWED_CSS_HOST or parsed.path != "/css2":
            raise ValueError(
                "URL refusée : seule https://fonts.googleapis.com/css2?... est autorisée."
            )
        return raw

    # Cas 2 : Nom de police (ex. "JetBrains Mono", "Inter")
    if not FAMILY_NAME_RE.match(raw):
        raise ValueError("Nom de police invalide (lettres, chiffres, espaces et tirets uniquement).")

    clean_weights = sorted({int(w) for w in (weights or [400, 600, 700]) if 100 <= int(w) <= 900})
    if not clean_weights:
        clean_weights = [400, 600, 700]

    encoded_family = quote_plus(raw)
    weights_str = ";".join(str(w) for w in clean_weights)
    return f"https://{ALLOWED_CSS_HOST}/css2?family={encoded_family}:wght@{weights_str}&display=swap"


def fetch_url_bytes(url: str, expected_host: str, max_bytes: int) -> bytes:
    """Télécharge une ressource en vérifiant strictement l'hôte et la taille maximale."""
    parsed = urlparse(url)
    if parsed.scheme != "https" or parsed.netloc != expected_host:
        raise ValueError(f"Hôte non autorisé : {parsed.netloc}")

    req = Request(url, headers={"User-Agent": MODERN_UA})
    try:
        with urlopen(req, timeout=HTTP_TIMEOUT) as resp:
            # Vérifie aussi l'URL finale après une éventuelle redirection
            final_parsed = urlparse(resp.geturl())
            if final_parsed.scheme != "https" or final_parsed.netloc != expected_host:
                raise ValueError(f"Redirection vers un hôte non autorisé : {final_parsed.netloc}")

            chunks = []
            total = 0
            while True:
                chunk = resp.read(32768)
                if not chunk:
                    break
                total += len(chunk)
                if total > max_bytes:
                    raise ValueError(f"Fichier trop volumineux (limite : {max_bytes // 1024} Ko).")
                chunks.append(chunk)
            return b"".join(chunks)
    except HTTPError as err:
        raise RuntimeError(f"Google Fonts a renvoyé HTTP {err.code} (vérifie le nom et les graisses).") from err
    except URLError as err:
        raise RuntimeError(f"Impossible de joindre Google Fonts (hors-ligne ?) : {err.reason}") from err


def parse_font_faces(css_text: str) -> list[dict]:
    """Extrait les blocs @font-face et filtre les sous-ensembles utiles."""
    all_blocks = []
    for match in FONT_FACE_RE.finditer(css_text):
        subset = (match.group(1) or "").strip().lower()
        body = match.group(2)

        fam_m = re.search(r"font-family:\s*['\"]?([^'\";]+)['\"]?", body)
        weight_m = re.search(r"font-weight:\s*([0-9]+)", body)
        style_m = re.search(r"font-style:\s*([a-z]+)", body)
        url_m = re.search(r"url\((https://fonts\.gstatic\.com/[^)\s\"']+\.woff2)\)", body)

        if not fam_m or not url_m:
            continue

        all_blocks.append({
            "subset": subset,
            "family": fam_m.group(1).strip(),
            "weight": weight_m.group(1) if weight_m else "400",
            "style": style_m.group(1) if style_m else "normal",
            "url": url_m.group(1),
            "body": body.strip(),
        })

    # Ne conserve que latin / latin-ext si présents, sinon tout
    preferred = [b for b in all_blocks if not b["subset"] or b["subset"] in PREFERRED_SUBSETS]
    return preferred if preferred else all_blocks


def remove_files_safely(filenames: list[str]) -> None:
    """Supprime uniquement des fichiers situés à l'intérieur de public/fonts/."""
    base_resolved = FONTS_DIR.resolve()
    for name in filenames:
        target = (FONTS_DIR / name).resolve()
        if target.is_relative_to(base_resolved) and target.is_file():
            try:
                target.unlink()
            except OSError:
                pass


def install_google_font(query: str, weights: list[int] | None = None) -> list[dict]:
    """Télécharge une ou plusieurs polices Google Fonts en local et met à jour fonts.css."""
    ensure_fonts_css()
    css_url = build_google_css_url(query, weights)
    css_bytes = fetch_url_bytes(css_url, ALLOWED_CSS_HOST, max_bytes=512 * 1024)
    css_text = css_bytes.decode("utf-8", errors="replace")

    blocks = parse_font_faces(css_text)
    if not blocks:
        raise RuntimeError("Aucun fichier .woff2 trouvé dans la réponse Google Fonts.")

    # Regroupe par famille (gère aussi les URLs multi-familles)
    grouped: dict[str, list[dict]] = {}
    for block in blocks:
        grouped.setdefault(block["family"], []).append(block)

    manifest = load_manifest()
    installed_entries = []
    downloaded_total_bytes = 0

    for family, fam_blocks in grouped.items():
        slug = slugify(family)
        # Nettoie les anciens fichiers si la police était déjà installée
        if slug in manifest:
            remove_files_safely(manifest[slug].get("files", []))

        saved_files = []
        fam_weights = set()
        local_css_parts = []
        fam_size = 0

        for idx, blk in enumerate(fam_blocks, start=1):
            woff2_data = fetch_url_bytes(blk["url"], ALLOWED_FONT_HOST, max_bytes=MAX_WOFF2_BYTES)
            downloaded_total_bytes += len(woff2_data)
            if downloaded_total_bytes > MAX_TOTAL_BYTES:
                remove_files_safely(saved_files)
                raise ValueError("Quota maximal de 10 Mo dépassé pour cette installation.")

            subset_tag = blk["subset"] or f"s{idx}"
            filename = f"{slug}-{blk['weight']}-{blk['style']}-{subset_tag}.woff2"
            target_path = (FONTS_DIR / filename).resolve()
            if not target_path.is_relative_to(FONTS_DIR.resolve()):
                raise ValueError("Nom de fichier police invalide.")

            atomic_write_bytes(target_path, woff2_data)
            saved_files.append(filename)
            fam_weights.add(blk["weight"])
            fam_size += len(woff2_data)

            # Remplace l'URL distante par le chemin local servi par server.py
            local_body = blk["body"].replace(blk["url"], f"/fonts/{filename}")
            local_css_parts.append(f"@font-face {{\n  {local_body}\n}}")

        entry = {
            "slug": slug,
            "family": family,
            "weights": sorted(fam_weights),
            "files": saved_files,
            "sizeBytes": fam_size,
            "css": "\n".join(local_css_parts),
        }
        manifest[slug] = entry
        installed_entries.append({
            "slug": slug,
            "family": family,
            "weights": entry["weights"],
            "fileCount": len(saved_files),
            "sizeKb": round(fam_size / 1024, 1),
        })

    save_manifest(manifest)
    rebuild_fonts_css(manifest)
    return installed_entries


def list_installed_fonts() -> list[dict]:
    """Renvoie la liste propre des polices locales pour l'interface web."""
    ensure_fonts_css()
    manifest = load_manifest()
    result = []
    for slug in sorted(manifest.keys()):
        entry = manifest[slug]
        result.append({
            "slug": slug,
            "family": entry.get("family", slug),
            "weights": entry.get("weights", []),
            "fileCount": len(entry.get("files", [])),
            "sizeKb": round(int(entry.get("sizeBytes", 0)) / 1024, 1),
        })
    return result


def delete_font_family(slug: str) -> bool:
    """Supprime une police locale et régénère public/fonts.css."""
    manifest = load_manifest()
    if slug not in manifest:
        return False
    remove_files_safely(manifest[slug].get("files", []))
    del manifest[slug]
    save_manifest(manifest)
    rebuild_fonts_css(manifest)
    return True


def install_default_fonts() -> list[dict]:
    """Télécharge Playfair Display et Poppins pour dev-wiki."""
    installed = []
    for family, weights in DEFAULT_FONTS:
        print(f"[POLICES] Téléchargement de {family} ({weights})...")
        res = install_google_font(family, weights)
        installed.extend(res)
    return installed


def main() -> None:
    parser = argparse.ArgumentParser(description="Télécharge des polices Google Fonts en local (.woff2).")
    parser.add_argument("query", nargs="?", help="Nom de police (ex. 'Inter') ou URL Google Fonts CSS2")
    parser.add_argument("--weights", default="400,600,700", help="Graisses séparées par des virgules")
    args = parser.parse_args()

    try:
        if args.query:
            weights = [int(w.strip()) for w in args.weights.split(",") if w.strip().isdigit()]
            res = install_google_font(args.query, weights)
        else:
            res = install_default_fonts()

        for item in res:
            print(f"[OK] {item['family']} : {item['fileCount']} fichiers ({item['sizeKb']} Ko)")
        print(f"[OK] Fichier généré : {FONTS_CSS_PATH}")
    except Exception as err:
        print(f"[ERREUR] {err}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()