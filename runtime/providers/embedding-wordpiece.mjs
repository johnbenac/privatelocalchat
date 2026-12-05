// SPDX-License-Identifier: AGPL-3.0-only
// A BERT WordPiece tokenizer for the embedding family (T910), pure: no DOM, no import, no network. It reads the model's own pinned tokenizer.json (BertNormalizer, BertPreTokenizer,
// WordPiece, a [CLS] ... [SEP] template, longest-first truncation) and refuses any tokenizer that is not exactly that shape, so a model with another tokenizer is reported unsupported
// instead of being silently tokenized wrongly.
//
// One deliberate difference from the reference implementations: the text a person types is DATA. A literal "[SEP]" or "[CLS]" in it is split like any other punctuation and never
// becomes a special token, so a text cannot forge the sequence boundaries. (The reference libraries match added tokens inside raw text.)
import { EmbeddingError } from "./embedding-core.mjs";

const unsupported = (message) => new EmbeddingError("embed-config-invalid", "tokenizer-unsupported", message);

const isWhitespace = (ch) => ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || /\p{Zs}/u.test(ch);
const isControl = (ch) => ch !== "\t" && ch !== "\n" && ch !== "\r" && /[\p{Cc}\p{Cf}]/u.test(ch);
const isPunct = (ch) => { const c = ch.codePointAt(0); return (c >= 33 && c <= 47) || (c >= 58 && c <= 64) || (c >= 91 && c <= 96) || (c >= 123 && c <= 126) || /\p{P}/u.test(ch); };
const isCjk = (c) => (c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf) || (c >= 0x20000 && c <= 0x2a6df) || (c >= 0x2a700 && c <= 0x2b73f) ||
  (c >= 0x2b740 && c <= 0x2b81f) || (c >= 0x2b820 && c <= 0x2ceaf) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0x2f800 && c <= 0x2fa1f);

/** BertNormalizer: clean_text, handle_chinese_chars, lowercase (which also strips accents when strip_accents is null, as the reference does). */
function normalize(text, { lowercase, stripAccents }) {
  let out = "";
  for (const ch of text) {
    const c = ch.codePointAt(0);
    if (c === 0 || c === 0xfffd || isControl(ch)) continue;
    if (isWhitespace(ch)) { out += " "; continue; }
    out += isCjk(c) ? ` ${ch} ` : ch;
  }
  if (lowercase) out = out.toLowerCase();
  if (stripAccents) out = out.normalize("NFD").replace(/\p{Mn}/gu, "");
  return out;
}

/** BertPreTokenizer: split on whitespace, and every punctuation character is a word of its own. */
function preTokenize(text) {
  const words = []; let current = "";
  for (const ch of text) {
    if (ch === " ") { if (current) words.push(current); current = ""; }
    else if (isPunct(ch)) { if (current) words.push(current); current = ""; words.push(ch); }
    else current += ch;
  }
  if (current) words.push(current);
  return words;
}

/**
 * Build a tokenizer from the parsed tokenizer.json (and, optionally, tokenizer_config.json for the length cap). Returns
 * { maxLength, tokenize(text) -> {ids, truncated} } where ids already include [CLS] and [SEP] and never exceed maxLength.
 */
export function createWordPiece(tokenizerJson, tokenizerConfig = null) {
  const t = tokenizerJson;
  if (!t || typeof t !== "object") throw unsupported("tokenizer.json is not an object.");
  const n = t.normalizer, p = t.pre_tokenizer, m = t.model, post = t.post_processor;
  if (n?.type !== "BertNormalizer" || p?.type !== "BertPreTokenizer" || m?.type !== "WordPiece" || post?.type !== "TemplateProcessing") throw unsupported("Only the BERT WordPiece tokenizer is supported.");
  if (n.lowercase !== true && n.lowercase !== false) throw unsupported("The normalizer does not say whether it lowercases.");
  const single = post.single;
  const expected = ["[CLS]", "A", "[SEP]"];
  if (!Array.isArray(single) || single.length !== 3 || single.some((s, i) => (s.SpecialToken?.id ?? s.Sequence?.id) !== expected[i])) throw unsupported("The template is not [CLS] text [SEP].");
  const vocab = m.vocab;
  if (!vocab || typeof vocab !== "object") throw unsupported("The tokenizer has no vocabulary.");
  const idOf = (token) => { const id = vocab[token]; if (!Number.isInteger(id)) throw unsupported(`The vocabulary has no ${token}.`); return id; };
  const unk = idOf(m.unk_token ?? "[UNK]"), cls = idOf("[CLS]"), sep = idOf("[SEP]");
  const prefix = m.continuing_subword_prefix ?? "##";
  const maxWord = Number.isInteger(m.max_input_chars_per_word) ? m.max_input_chars_per_word : 100;
  const declared = [t.truncation?.max_length, tokenizerConfig?.max_length].filter((x) => Number.isInteger(x) && x > 2);
  if (!declared.length) throw unsupported("The tokenizer declares no maximum length.");
  const maxLength = Math.min(...declared);
  const map = new Map(Object.entries(vocab));
  const norm = { lowercase: n.lowercase, stripAccents: n.strip_accents === null || n.strip_accents === undefined ? n.lowercase : n.strip_accents === true };

  function wordPiece(word) {
    const chars = Array.from(word);
    if (chars.length > maxWord) return [unk];
    const pieces = []; let start = 0;
    while (start < chars.length) {
      let end = chars.length, found = null;
      while (start < end) {
        const piece = (start > 0 ? prefix : "") + chars.slice(start, end).join("");
        if (map.has(piece)) { found = map.get(piece); break; }
        end--;
      }
      if (found === null) return [unk];   // a word with any unknown piece is one [UNK], as the reference does
      pieces.push(found); start = end;
    }
    return pieces;
  }

  return Object.freeze({
    maxLength,
    tokenize(text) {
      const body = [];
      for (const word of preTokenize(normalize(String(text), norm))) for (const id of wordPiece(word)) body.push(id);
      const room = maxLength - 2;
      const truncated = body.length > room;
      return { ids: [cls, ...(truncated ? body.slice(0, room) : body), sep], truncated };
    }
  });
}
