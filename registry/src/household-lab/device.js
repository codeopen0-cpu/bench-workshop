// The household physics lab's one part with a mind of its own: the stopwatch. It counts the
// simulation's time (io.time), so it reads true however fast or slow the bench runs.
bench.device('stopwatch', (part) => {
  const lcd = part.screen('lcd');
  let running = false;
  let since = 0; // when the current run began (sim seconds)
  let banked = 0; // time from earlier runs (stopped and started again)
  let now = 0;
  const laps = []; // lap times (from the start)
  const fmt = (s) => {
    const m = Math.floor(s / 60);
    const r = s - m * 60;
    return `${String(m).padStart(2, '0')}:${r.toFixed(2).padStart(5, '0')}`;
  };
  const shown = () => banked + (running ? now - since : 0);
  return {
    step(io) {
      now = io.time;
      for (let n = part.control('go').presses(); n > 0; n--) {
        if (running) { banked += now - since; running = false; part.log(`stopwatch stopped at ${fmt(banked)}`); }
        else { since = now; running = true; part.log(`stopwatch started at sim time ${now.toFixed(3)} s`); }
      }
      for (let n = part.control('lap').presses(); n > 0; n--) {
        if (running || banked > 0) {
          laps.push(shown());
          if (laps.length > 20) laps.shift();
          part.log(`lap ${laps.length}: ${fmt(shown())}`);
        }
      }
      for (let n = part.control('reset').presses(); n > 0; n--) {
        running = false; banked = 0; laps.length = 0;
      }
      lcd.light(true);
      lcd.print(0, 0, fmt(shown()));
    },
    status() {
      const out = [`${running ? 'running' : banked > 0 ? 'stopped' : 'ready'}: ${fmt(shown())}`];
      if (laps.length) {
        const splits = laps.map((t, i) => t - (i ? laps[i - 1] : 0));
        out.push(`laps: ${splits.map((s) => s.toFixed(2)).join(', ')} s`);
        out.push(`average lap ${(laps[laps.length - 1] / laps.length).toFixed(3)} s`);
      }
      return out;
    },
  };
});
