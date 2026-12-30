// Work asked for many times in a row, done once: soon(fn, wait) gives a
// function that runs fn when it has been quiet for wait() ms, or MOST ms after
// it was first asked for. Everyone who asked gets the promise of that one run.
const MOST = 1000;
function soon(fn, wait) {
  let timer = null, first = 0, all = null;
  return () => {
    if (!all) { first = Date.now(); let done; all = { promise: new Promise((r) => { done = r; }), done }; }
    clearTimeout(timer);
    const mine = all;
    timer = setTimeout(() => { all = null; timer = null; mine.done(Promise.resolve().then(fn)); }, Math.max(0, Math.min(wait(), first + MOST - Date.now())));
    return mine.promise;
  };
}
module.exports = { soon, MOST };
