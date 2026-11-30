// The documents a receiving individual may be told about (docs/RECEIVER-POLICY.md): the library documents the conversation's own messages carry, read from the document store.
// Each is handed to the composer with the message that carried it and NO audience of its own, which the composer reads as "the person's own": it is told only when that carrying
// message is itself permitted to the receiver. Nothing else in the library is gathered here (binding private documents and live feeds is DATA-SOURCES, not this file).
//
// createReceiverDocuments({ store }) -> { gather(thread, view) -> { documents, omitted }, documents(thread, view) -> documents }
//   store: { get(id) -> { id, name, text } | null }   (chat/documents/doc-store.mjs)
//   omitted: [{ id, name, why: 'unavailable' | 'too-long' | 'not-text' }]  documents the receiver is NOT given, named so the person can see why
export const MAX_DOCUMENT_CHARS = 20000;

export function createReceiverDocuments({ store }) {
  async function gather(thread, view) {
    const documents = [], omitted = [], seen = new Set();
    for (const message of view?.messages || []) {
      if (!message || message.notice || message.excluded) continue;
      for (const attachment of message.attachments || []) {
        if (!attachment || typeof attachment.id !== 'string' || seen.has(attachment.id)) continue;
        seen.add(attachment.id);
        const name = typeof attachment.name === 'string' ? attachment.name : attachment.id;
        if (attachment.kind === 'image') { omitted.push({ id: attachment.id, name, why: 'not-text' }); continue; }
        let doc = null; try { doc = await store.get(attachment.id); } catch { doc = null; }
        if (!doc || typeof doc.text !== 'string') { omitted.push({ id: attachment.id, name, why: 'unavailable' }); continue; }
        if (doc.text.length > MAX_DOCUMENT_CHARS) { omitted.push({ id: attachment.id, name: typeof doc.name === 'string' ? doc.name : name, why: 'too-long' }); continue; }
        documents.push({ id: attachment.id, name: typeof doc.name === 'string' ? doc.name : name, text: doc.text, attachedTo: message.id });
      }
    }
    return { documents, omitted };
  }
  return { gather, documents: async (thread, view) => (await gather(thread, view)).documents };
}
