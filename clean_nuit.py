import argparse
import html
import json
import re
import shutil
import unicodedata
from pathlib import Path

FICHES_PATH = Path("data/fiches_nuit.json")

# Mots vides ignorés lors de la détection sémantique
STOP_WORDS = {
    "avec", "dans", "pour", "sans", "une", "des", "les", "sur", "par",
    "html", "html5", "css", "css3", "js", "javascript", "python", "json",
    "natif", "native", "natives", "natifs", "api", "en", "de", "du", "la", "le", "un", "et",
}


def normalize_tokens(text: str) -> set[str]:
    """Normalise une chaîne en ensemble de mots-clés sans accents."""
    ascii_text = unicodedata.normalize("NFKD", text.lower()).encode("ascii", "ignore").decode("ascii")
    words = re.findall(r"[a-z0-9]+", ascii_text)
    return {w for w in words if len(w) > 2 and w not in STOP_WORDS}


def card_quality_score(card: dict) -> int:
    """Calcule un score simple pour garder la meilleure version d'un ID en double."""
    score = 0
    score += len(card.get("intents", [])) * 20
    score += len(card.get("summary", ""))
    score += len(card.get("code", ""))
    score += 50 if card.get("previewHtml", "").strip() else 0
    # Pénalise les anciens IDs générés automatiquement
    if str(card.get("id", "")).startswith("card-"):
        score -= 200
    return score


def clean_html_entities(card: dict) -> bool:
    """Décode les entités HTML parasites dans code, summary et title."""
    changed = False
    for field in ("title", "summary", "code"):
        original = card.get(field, "")
        if isinstance(original, str) and ("&" in original):
            decoded = html.unescape(original)
            if decoded != original:
                card[field] = decoded
                changed = True
    return changed


def find_semantic_duplicates(cards: list[dict], threshold: float = 0.45) -> list[tuple[dict, dict, float]]:
    """Repère les paires de fiches très proches dans un même langage (indice de Jaccard)."""
    token_cache = [
        normalize_tokens(f"{c.get('id', '')} {c.get('title', '')}")
        for c in cards
    ]
    suspects = []
    for i in range(len(cards)):
        for j in range(i + 1, len(cards)):
            if cards[i].get("lang") != cards[j].get("lang"):
                continue
            t1, t2 = token_cache[i], token_cache[j]
            if not t1 or not t2:
                continue
            jaccard = len(t1 & t2) / len(t1 | t2)
            if jaccard >= threshold:
                suspects.append((cards[i], cards[j], jaccard))
    suspects.sort(key=lambda x: x[2], reverse=True)
    return suspects


def main():
    parser = argparse.ArgumentParser(description="Nettoie et audite data/fiches.json.")
    parser.add_argument("--apply", action="store_true", help="Applique les modifications dans data/fiches.json")
    parser.add_argument("--remove", nargs="*", default=[], help="Liste d'IDs exacts à supprimer manuellement")
    args = parser.parse_args()

    if not FICHES_PATH.exists():
        print(f"[ERREUR] Fichier introuvable : {FICHES_PATH}")
        return

    cards = json.loads(FICHES_PATH.read_text(encoding="utf-8"))
    print(f"[INFO] Fiches initiales : {len(cards)}")

    # 1. Suppression manuelle si --remove est fourni
    to_remove = set(args.remove)
    if to_remove:
        before = len(cards)
        cards = [c for c in cards if c.get("id") not in to_remove]
        print(f"[INFO] Suppressions manuelles : {before - len(cards)}")

    # 2. Dédoublonnage des IDs exacts (garde la meilleure version)
    by_id: dict[str, dict] = {}
    exact_dupes = []
    for card in cards:
        cid = card.get("id", "")
        if cid not in by_id:
            by_id[cid] = card
        else:
            exact_dupes.append(cid)
            if card_quality_score(card) > card_quality_score(by_id[cid]):
                by_id[cid] = card

    cleaned_cards = list(by_id.values())
    print(f"[INFO] Doublons d'ID exacts retirés : {len(exact_dupes)} -> {sorted(set(exact_dupes))}")

    # 3. Nettoyage des entités HTML dans code/summary/title
    unescaped_ids = [c["id"] for c in cleaned_cards if clean_html_entities(c)]
    print(f"[INFO] Fiches nettoyées d'entités HTML : {len(unescaped_ids)} -> {unescaped_ids}")

    # 4. Audit des doublons sémantiques probables
    suspects = find_semantic_duplicates(cleaned_cards)
    print(f"\n[AUDIT] Doublons sémantiques probables ({len(suspects)} paires) :")
    for c1, c2, score in suspects:
        print(f"  - ({score:.0%}) [{c1['lang']}] {c1['id']}  <->  {c2['id']}")
        print(f"      1: {c1['title']}")
        print(f"      2: {c2['title']}")

    if not args.apply:
        print("\n[DRY-RUN] Aucune écriture effectuée. Relance avec --apply pour sauvegarder.")
        return

    backup_path = FICHES_PATH.with_suffix(".json.clean.bak")
    shutil.copy2(FICHES_PATH, backup_path)
    FICHES_PATH.write_text(json.dumps(cleaned_cards, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\n[OK] Sauvegarde : {backup_path}")
    print(f"[OK] {len(cleaned_cards)} fiches enregistrées dans {FICHES_PATH}.")


if __name__ == "__main__":
    main()