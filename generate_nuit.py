import html
import json
import os
import re
import signal
import subprocess
import sys
import time
import unicodedata
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

# --- CONFIGURATION ---
BASE_DIR = Path(__file__).resolve().parent
LM_STUDIO_URL = os.environ.get("LM_STUDIO_URL", "http://localhost:1235/v1/chat/completions")
FICHES_PATH = BASE_DIR / "data" / "fiches.json"          # Lecture seule (référence)
OUTPUT_PATH = BASE_DIR / "data" / "fiches_nuit.json"     # Écriture isolée
BATCH_SIZE = 10                                          # Taille de chaque lot

LANG_PREFIXES = {
    "html": "html-",
    "css": "css-",
    "js": "js-",
    "python": "py-",
    "json": "json-",
}

ALLOWED_LANGS = set(LANG_PREFIXES.keys())
REQUIRED_KEYS = {"id", "lang", "title", "intents", "summary", "code", "previewHtml"}
STOP_WORDS = {
    "avec", "dans", "pour", "sans", "une", "des", "les", "sur", "par",
    "html", "html5", "css", "css3", "js", "javascript", "python", "json",
    "natif", "native", "natives", "natifs", "api", "en", "de", "du", "la", "le", "un", "et",
}

# Mots purement anglais (hors mots-clés techniques) interdits dans les intents
ENGLISH_INTENT_WORDS = {
    "how", "to", "with", "without", "the", "from", "into", "using", "in", "for", "of", "and",
    "create", "make", "validate", "example", "examples", "tutorial", "implementing",
    "between", "convert", "handle", "handling", "check", "find", "cancel", "stop",
    "remove", "update", "files", "structure", "response", "execution", "links",
}

STOP_REQUESTED = False


def _handle_sigterm(signum, frame):
    """Permet un arrêt propre sous Linux (NUC) quand on clique sur Arrêter dans le web."""
    global STOP_REQUESTED
    STOP_REQUESTED = True


if hasattr(signal, "SIGTERM"):
    signal.signal(signal.SIGTERM, _handle_sigterm)


def atomic_write_json(path: Path, data) -> None:
    """Écriture atomique pour éviter toute corruption si le script est interrompu."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    tmp_path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp_path, path)


def normalize_tokens(text: str) -> set[str]:
    """Normalise une chaîne en ensemble de mots-clés sans accents."""
    ascii_text = unicodedata.normalize("NFKD", text.lower()).encode("ascii", "ignore").decode("ascii")
    words = re.findall(r"[a-z0-9]+", ascii_text)
    return {w for w in words if len(w) > 2 and w not in STOP_WORDS}


def is_semantic_duplicate(
    cand_id: str,
    cand_title: str,
    lang: str,
    existing_cards: list[dict],
    threshold: float = 0.45,
) -> bool:
    """Vérifie si un sujet chevauche trop une fiche existante du même langage."""
    cand_tokens = normalize_tokens(f"{cand_id} {cand_title}")
    if not cand_tokens:
        return False
    for card in existing_cards:
        if card.get("lang") != lang:
            continue
        card_tokens = normalize_tokens(f"{card.get('id', '')} {card.get('title', '')}")
        if not card_tokens:
            continue
        jaccard = len(cand_tokens & card_tokens) / len(cand_tokens | card_tokens)
        if jaccard >= threshold:
            return True
    return False


SYSTEM_PROMPT = r"""Tu es un générateur strict de fiches techniques JSON pour un wiki développeur en français (HTML5, CSS3, JavaScript natif, Python 3 bibliothèque standard, JSON).

FORMAT DE SORTIE OBLIGATOIRE :
- Réponds UNIQUEMENT avec un seul objet JSON valide commençant par { et finissant par }.
- INTERDICTION absolue : texte avant/après, balises ```json, commentaires // ou /* */, virgules finales.
- Échappe correctement tous les guillemets internes (\") et retours à la ligne (\n) dans les chaînes JSON.

RÈGLES PAR CHAMP :
1. "id" : identifiant exact fourni dans la consigne (préfixe obligatoire : html-, css-, js-, py-, json-).
2. "lang" : valeur exacte parmi "html", "css", "js", "python", "json".
3. "title" : titre court, technique et précis en français (sans point final).
4. "intents" : tableau de EXACTEMENT 5 requêtes courtes de recherche en français, tout en minuscules, sans point d'interrogation "?". Chaque intent doit correspondre strictement à ce que montre le champ "code".
5. "summary" : 1 à 2 phrases directes expliquant le rôle technique, l'intérêt et les éventuels pièges/bonnes pratiques (sécurité, accessibilité). INTERDICTION de commencer par "Comment...", "Cette fiche..." ou "Voici...".
6. "code" : extrait ciblé, moderne, 100 % natif (zéro bibliothèque/framework externe), variables et noms techniques en anglais, commentaires obligatoires en français.
7. "previewHtml" :
   - Si lang est "js", "python" ou "json" : chaîne vide "" OBLIGATOIRE.
   - Si lang est "html" ou "css" : aperçu HTML/CSS 100 % autonome (rendu dans un iframe sandbox), sans aucune image/URL externe (utiliser CSS pur ou SVG inline si besoin). Utilise strictement la palette : #F7F4EF (fond), #EFEAE1 (surface), #22211F (texte), #C45B3B (accent). Si aucun rendu visuel pertinent n'est possible sans média externe, mets "".

EXEMPLE DE RÉFÉRENCE ATTENDU :
{
  "id": "css-accent-color-forms",
  "lang": "css",
  "title": "Styliser les contrôles natifs avec accent-color",
  "intents": [
    "changer couleur checkbox css",
    "propriete accent-color css",
    "colorer bouton radio et range css",
    "harmoniser formulaire natif css",
    "style checkbox sans tout recoder"
  ],
  "summary": "La propriété accent-color teinte automatiquement les cases à cocher, boutons radio, curseurs et barres progress tout en préservant l'accessibilité et le contraste natifs.",
  "code": "/* Appliquer la couleur d'accent aux contrôles natifs */\nform {\n  accent-color: #C45B3B;\n}\n\n:root {\n  color-scheme: light dark;\n}",
  "previewHtml": "<style>.ac{display:flex;flex-direction:column;gap:10px;background:#F7F4EF;border:1px solid #EFEAE1;border-radius:8px;padding:14px;font-family:system-ui,sans-serif;font-size:13px;color:#22211F;accent-color:#C45B3B}.ac-row{display:flex;align-items:center;gap:12px}</style><div class=\"ac\"><div class=\"ac-row\"><label><input type=\"checkbox\" checked> Case cochée</label><label><input type=\"radio\" name=\"d\" checked> Radio active</label></div><input type=\"range\" min=\"0\" max=\"100\" value=\"70\"></div>"
}"""


def get_model_id() -> str:
    """Récupère automatiquement l'ID exact du modèle Qwen disponible dans LM Studio."""
    models_url = LM_STUDIO_URL.replace("/chat/completions", "/models")
    try:
        with urlopen(models_url, timeout=10) as resp:
            models = json.loads(resp.read().decode("utf-8")).get("data", [])
    except (HTTPError, URLError, OSError) as err:
        print(f"[ERREUR] Impossible de joindre LM Studio sur {models_url} : {err}")
        sys.exit(1)

    for m in models:
        if "qwen" in m["id"].lower():
            return m["id"]
    if not models:
        raise RuntimeError("Aucun modèle trouvé dans LM Studio.")
    return models[0]["id"]


MODEL_ID = None


def call_qwen(messages: list[dict], temperature: float = 0.4, max_tokens: int = 2048) -> str:
    global MODEL_ID
    if MODEL_ID is None:
        MODEL_ID = get_model_id()
        print(f"[INFO] Modèle sélectionné : {MODEL_ID} ({LM_STUDIO_URL})")

    payload = {
        "model": MODEL_ID,
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max_tokens,
        "stream": False,
    }
    req = Request(
        LM_STUDIO_URL,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    try:
        with urlopen(req, timeout=180) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            return data["choices"][0]["message"]["content"].strip()
    except HTTPError as err:
        body = err.read().decode("utf-8", errors="replace")
        print(f"\n[ERREUR HTTP {err.code}] Réponse LM Studio : {body}")
        sys.exit(1)
    except URLError as err:
        print(f"\n[ERREUR] Impossible de joindre LM Studio sur {LM_STUDIO_URL} : {err}")
        sys.exit(1)


def extract_json(raw_text: str):
    """Extrait le premier bloc JSON (objet ou tableau) et le parse."""
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw_text.strip(), flags=re.IGNORECASE)
    match = re.search(r"(\[.*\]|\{.*\})", cleaned, flags=re.DOTALL)
    if not match:
        raise ValueError("Aucun bloc JSON trouvé dans la réponse.")
    return json.loads(match.group(1))


def propose_topics(existing_cards: list[dict], count: int) -> list[dict]:
    """Passe 1 : demande à Qwen une liste de nouveaux sujets sans doublon."""
    existing_ids = {c["id"] for c in existing_cards}

    by_lang: dict[str, list[str]] = {lang: [] for lang in sorted(ALLOWED_LANGS)}
    for card in existing_cards:
        lang = card.get("lang", "")
        if lang in by_lang:
            by_lang[lang].append(card["id"])

    existing_summary = "\n".join(
        f"- {lang.upper()} ({len(ids)}) : {', '.join(sorted(ids))}"
        for lang, ids in by_lang.items()
    )

    request_count = count + max(4, count // 2)

    prompt = (
        f"Propose exactement {request_count} nouveaux sujets de fiches techniques utiles et variés, "
        f"répartis équitablement entre html, css, js, python et json.\n"
        f"PRÉFIXES D'ID OBLIGATOIRES : html-, css-, js-, py- (pour python), json-.\n"
        f"INTERDICTION absolue de reprendre un sujet ou un concept proche de ces IDs déjà couverts :\n"
        f"{existing_summary}\n\n"
        f"Réponds UNIQUEMENT avec un tableau JSON :\n"
        f'[{{"id": "py-mon-sujet", "lang": "python", "title": "Titre en français"}}]'
    )
    raw = call_qwen(
        [
            {"role": "system", "content": "Tu réponds uniquement en JSON valide, sans texte autour."},
            {"role": "user", "content": prompt},
        ],
        temperature=0.65,
        max_tokens=3000,
    )
    topics = extract_json(raw)
    if not isinstance(topics, list):
        print(f"[DEBUG] Réponse inattendue (pas une liste) : {raw[:300]}")
        return []

    lang_aliases = {"javascript": "js", "py": "python", "html5": "html", "css3": "css"}
    valid_topics = []
    seen_ids = set(existing_ids)
    reference_cards = list(existing_cards)

    for t in topics:
        if not isinstance(t, dict):
            continue
        lang = t.get("lang", "").strip().lower()
        lang = lang_aliases.get(lang, lang)
        title = t.get("title", "").strip()
        tid = t.get("id", "").strip().lower()

        if lang not in ALLOWED_LANGS or not title or not tid:
            continue

        prefix = LANG_PREFIXES[lang]
        if lang == "python" and tid.startswith("python-"):
            tid = "py-" + tid[len("python-"):]
        elif not tid.startswith(prefix):
            tid = prefix + tid

        if tid in seen_ids:
            continue
        if is_semantic_duplicate(tid, title, lang, reference_cards):
            print(f"[FILTRE] Doublon sémantique ignoré : {tid} ({title})")
            continue

        topic = {"id": tid, "lang": lang, "title": title}
        valid_topics.append(topic)
        seen_ids.add(tid)
        reference_cards.append(topic)

        if len(valid_topics) >= count:
            break

    if not valid_topics:
        print(f"[DEBUG] Aucun sujet retenu. Réponse brute Qwen :\n{raw[:500]}")
    return valid_topics


def generate_card(topic: dict) -> dict | None:
    """Passe 2 : génère une seule fiche complète et valide son schéma."""
    preview_rule = (
        "Remplis previewHtml avec un aperçu visuel autonome (palette #F7F4EF, #EFEAE1, #22211F, #C45B3B)."
        if topic["lang"] in {"html", "css"}
        else 'previewHtml DOIT être une chaîne vide "".'
    )
    prompt = (
        f"Génère UNE SEULE fiche JSON (un objet {{...}}, pas un tableau) pour :\n"
        f'- id : "{topic["id"]}"\n'
        f'- lang : "{topic["lang"]}"\n'
        f'- title : "{topic["title"]}"\n'
        f"{preview_rule}"
    )
    raw = call_qwen(
        [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": prompt},
        ],
        temperature=0.35,
        max_tokens=2048,
    )
    card = extract_json(raw)
    if isinstance(card, list) and len(card) == 1:
        card = card[0]
    if not isinstance(card, dict) or not REQUIRED_KEYS.issubset(card.keys()):
        return None

    card["id"] = topic["id"]
    card["lang"] = topic["lang"]

    for field in ("title", "summary", "code"):
        if isinstance(card.get(field), str):
            card[field] = html.unescape(card[field])

    if not isinstance(card["intents"], list):
        return None
    clean_intents = []
    for raw_intent in card["intents"]:
        intent = str(raw_intent).strip().lower().rstrip("?")
        words = set(re.findall(r"[a-z]+", intent))
        if intent and not (words & ENGLISH_INTENT_WORDS):
            clean_intents.append(intent)
    if len(clean_intents) < 3:
        print("(intents en anglais détectés) ", end="")
        return None
    card["intents"] = clean_intents[:5]

    if not str(card["code"]).strip() or not str(card["summary"]).strip():
        return None

    if card["lang"] in {"js", "python", "json"}:
        card["previewHtml"] = ""
    return card


def main():
    target_total = int(sys.argv[1]) if len(sys.argv) > 1 else 100
    if not FICHES_PATH.exists():
        print(f"[ERREUR] Fichier de référence introuvable : {FICHES_PATH}")
        sys.exit(1)

    base_fiches = json.loads(FICHES_PATH.read_text(encoding="utf-8"))
    new_fiches = (
        json.loads(OUTPUT_PATH.read_text(encoding="utf-8"))
        if OUTPUT_PATH.exists()
        else []
    )
    all_fiches = base_fiches + new_fiches
    existing_ids = {c["id"] for c in all_fiches}

    print(f"[INFO] Référence : {len(base_fiches)} fiches | Déjà en nuit : {len(new_fiches)} | Objectif : +{target_total}")

    added_total = 0
    empty_batches = 0

    try:
        while added_total < target_total and not STOP_REQUESTED:
            batch_count = min(BATCH_SIZE, target_total - added_total)
            print(f"\n=== Lot ({added_total}/{target_total}) : demande de {batch_count} sujets ===")

            try:
                topics = propose_topics(all_fiches, batch_count)
            except Exception as err:
                print(f"[ERREUR] propose_topics : {err}")
                empty_batches += 1
                if empty_batches >= 3:
                    break
                time.sleep(10)
                continue

            if not topics:
                empty_batches += 1
                print(f"[WARN] Lot vide ({empty_batches}/3)")
                if empty_batches >= 3:
                    print("[STOP] Trop de lots vides consécutifs, arrêt propre.")
                    break
                time.sleep(5)
                continue

            empty_batches = 0
            for i, topic in enumerate(topics, start=1):
                if STOP_REQUESTED:
                    print("\n[STOP] Arrêt demandé : progression sauvegardée.")
                    break

                t0 = time.perf_counter()
                print(f"[{i}/{len(topics)}] {topic['id']} ({topic['lang']})...", end=" ", flush=True)
                card = None
                last_err = None
                for _ in range(2):
                    try:
                        card = generate_card(topic)
                        if card:
                            break
                    except Exception as err:
                        last_err = err

                if card and card["id"] not in existing_ids:
                    new_fiches.append(card)
                    all_fiches.append(card)
                    existing_ids.add(card["id"])
                    atomic_write_json(OUTPUT_PATH, new_fiches)
                    added_total += 1
                    print(f"OK ({time.perf_counter() - t0:.1f}s) [Total nuit: {len(new_fiches)}]")
                elif last_err:
                    print(f"ÉCHEC ({last_err})")
                else:
                    print("IGNORÉE (schéma invalide ou doublon)")

            if not STOP_REQUESTED:
                time.sleep(5)  # Petite pause GPU entre deux lots
    except KeyboardInterrupt:
        print("\n[STOP] Arrêt manuel (Ctrl+C) : progression sauvegardée.")

    print(f"\nTerminé : {added_total} fiches ajoutées dans {OUTPUT_PATH} (total : {len(new_fiches)}).")
    clean_script = BASE_DIR / "clean_nuit.py"
    if clean_script.exists():
        print("\n--- Audit automatique (clean_nuit.py) ---")
        subprocess.run([sys.executable, str(clean_script)], cwd=str(BASE_DIR), check=False)


if __name__ == "__main__":
    main()