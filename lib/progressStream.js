const { Transform } = require("stream");

// Pass-through stream that reports the cumulative byte count.
function countingStream(onBytes) {
  let seen = 0;
  return new Transform({
    transform(chunk, enc, cb) {
      seen += chunk.length;
      if (onBytes) onBytes(seen);
      cb(null, chunk);
    },
  });
}

module.exports = { countingStream };
