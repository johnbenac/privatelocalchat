// Who may use the model files next (docs/MODEL-UI-PLAN.md). The app looks at the saved files by itself, at start and when Settings opens, and the model host does one thing at a time.
// That look is not the person's doing, so it must never refuse what they press: their action waits for a look that is running, and the next look waits for their action. Pure: no page, no storage.
export function createFileTurns({ busy, pause = ms => new Promise(done => setTimeout(done, ms)), limitMs = 120000 }) {
  let wanted = 0, looking = 0;
  // `free` is asked and `run` is started in one step, with nothing in between: two callers can never both find the files free
  const start = async (free, run) => { for (let waited = 0; waited < limitMs && !free(); waited += 100) await pause(100); return run(); };
  return {
    /** Runs what the person asked for as soon as no look at the files is running. A real transfer or a loading model is left to `run` to refuse in words. */
    async forPerson(run) { wanted++; try { return await start(() => !looking && busy() !== 'inspect', run); } finally { wanted--; } },
    /** Runs a look the app takes by itself, when nothing else is going on and the person is not waiting. */
    look: run => start(() => !looking && !busy() && !wanted, async () => { looking++; try { return await run(); } finally { looking--; } })
  };
}
