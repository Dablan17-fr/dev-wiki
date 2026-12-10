import argparse
import ast
import json
import re
import shutil
import unicodedata
from collections import Counter
from pathlib import Path

BASE_PATH = Path("data/fiches.json")
NUIT_PATH = Path("data/fiches_nuit.json")

BANNED_LIBS = {
    "pandas", "numpy", "django", "flask", "requests", "aiohttp", "websockets",
    "pytz", "pythonjsonlogger", "joi", "express", "multer", "axios", "lodash",
    "jquery", "bootstrap", "tailwind", "react", "vue", "date-fns", "swagger",
}

DOUBLED_PREFIXES = ("html-html", "css-css-", "js-js-", "py-py-", "json-json-")

STOP_WORDS = {
    "avec", "dans", "pour", "sans", "une", "des", "les", "sur", "par",
    "html", "html5", "css", "css3", "js", "javascript", "python", "json",
    "natif", "native", "natives", "natifs", "api", "en", "de", "du", "la",
    "le", "un", "et", "exemple", "exemples", "example", "utilisation", "utiliser",
}


def normalize_tokens(text: str) -> set[str]:
    ascii_text = unicodedata.normalize("NFKD", text.lower()).encode("ascii", "ignore").decode("ascii")
    words = re.findall(r"[a-z0-9]+", ascii_text)
    return {w for w in words if len(w) > 2 and w not in STOP_WORDS}


def is_duplicate(card: dict, ref_cards: list[dict], threshold: float = 0.38) -> bool:
    t1 = normalize_tokens(f"{card.get('id', '')} {card.get('title', '')}")
    if not t1:
        return False
    for ref in ref_cards:
        if ref.get("lang") != card.get("lang"):
            continue
        t2 = normalize_tokens(f"{ref.get('id', '')} {ref.get('title', '')}")
        if not t2:
            continue
        if (len(t1 & t2) / len(t1 | t2)) >= threshold:
            return True
    return False


def check_card(card: dict) -> str | None:
    """Retourne la raison du rejet, ou None si la fiche est propre."""
    cid = str(card.get("id", ""))
    lang = str(card.get("lang", ""))
    code = str(card.get("code", ""))
    preview = str(card.get("previewHtml", ""))
    full_text = f"{cid} {card.get('title', '')} {code}".lower()

    # 1. Préfixe doublé
    if cid.startswith(DOUBLED_PREFIXES):
        return "prefixe_double"

    # 2. Bibliothèque externe bannie
    tokens = set(re.findall(r"[a-z0-9_-]+", full_text))
    if tokens & BANNED_LIBS:
        return "lib_externe"

    # 3. Syntaxe Python réelle (détecte //, await hors async, indentation cassée, etc.)
    if lang == "python":
        try:
            ast.parse(code)
        except SyntaxError:
            return "syntaxe_python_invalide"

    # 4. JSON valide (rejette les fiches json qui contiennent du JS ou des commentaires //)
    if lang == "json":
        try:
            json.loads(code)
        except json.JSONDecodeError:
            return "json_invalide"

    # 5. previewHtml non autonome (URL externe ou faux base64)
    if lang in {"html", "css"} and preview:
        if re.search(r"https?://", preview, re.IGNORECASE) or "[BASE64" in preview:
            return "preview_externe_ou_casse"

    return None


def main():
    parser = argparse.ArgumentParser(description="Filtre fiches_nuit.json et fusionne les fiches propres.")
    parser.add_argument("--merge", action="store_true", help="Ajoute les fiches valides dans data/fiches.json")
    args = parser.parse_args()

    base_cards = json.loads(BASE_PATH.read_text(encoding="utf-8"))
    nuit_cards = json.loads(NUIT_PATH.read_text(encoding="utf-8"))

    ref_cards = list(base_cards)
    existing_ids = {c["id"] for c in base_cards}

    kept = []
    reasons = Counter()

    for card in nuit_cards:
        cid = card.get("id", "")
        if cid in existing_ids:
            reasons["doublon_id"] += 1
            continue

        err = check_card(card)
        if err:
            reasons[err] += 1
            continue

        if is_duplicate(card, ref_cards):
            reasons["doublon_semantique"] += 1
            continue

        kept.append(card)
        ref_cards.append(card)
        existing_ids.add(cid)

    print(f"[INFO] Fiches de nuit analysées : {len(nuit_cards)}")
    print(f"[OK]   Fiches 100% propres retenues : {len(kept)}")
    print("[INFO] Rejets par motif :")
    for reason, count in reasons.most_common():
        print(f"  - {reason} : {count}")

    by_lang = Counter(c["lang"] for c in kept)
    print(f"[INFO] Répartition retenue : {dict(by_lang)}")

    if not args.merge:
        print("\n[DRY-RUN] Aucune fusion effectuée. Relance avec --merge pour ajouter à data/fiches.json.")
        return

    backup_path = BASE_PATH.with_suffix(".json.before_nuit.bak")
    shutil.copy2(BASE_PATH, backup_path)
    merged = base_cards + kept
    BASE_PATH.write_text(json.dumps(merged, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\n[OK] Sauvegarde : {backup_path}")
    print(f"[OK] Fusion terminée : {len(merged)} fiches au total dans {BASE_PATH}.")


if __name__ == "__main__":
    main()