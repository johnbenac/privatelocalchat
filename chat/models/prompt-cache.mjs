// Receiver-bound prompts never reuse a prefix. An ordinary turn starts fresh
// after a receiver or interruption and must finish before ordinary reuse resumes.
export function createPromptCachePolicy() {
  let fresh = false;
  return {
    begin(bound) {
      const cache = !bound && !fresh;
      if (bound) fresh = true;
      return cache;
    },
    finish(bound) {
      if (!bound) fresh = false;
    },
    interrupt() {
      fresh = true;
    }
  };
}
