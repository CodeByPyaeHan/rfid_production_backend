const mongoose = require("mongoose");

function isTransactionUnsupportedError(err) {
  const message = String(err?.message || "");
  return (
    /transaction numbers are only allowed on a replica set member or mongos/i.test(
      message,
    ) ||
    /transactions are not supported/i.test(message) ||
    (err?.code === 20 && /transaction/i.test(message))
  );
}

async function withTransaction(fn, options = {}) {
  const session = await mongoose.startSession();
  const afterCommitCallbacks = [];
  const registerAfterCommit = (cb) => afterCommitCallbacks.push(cb);
  let commitAttempted = false;

  try {
    session.startTransaction();
    const result = await fn(session, registerAfterCommit);

    commitAttempted = true;
    await session.commitTransaction();

    for (const cb of afterCommitCallbacks) cb();
    return result;
  } catch (err) {
    if (!commitAttempted) {
      try {
        await session.abortTransaction();
      } catch (abortErr) {
        console.error(
          "[withTransaction] Secondary abortTransaction error (ignored):",
          abortErr.message,
        );
      }
    }

    // Opt-in fallback for standalone MongoDB deployments. The callback must
    // be safe to run with a null session when transactions are unavailable.
    if (
      options.standaloneFallback === true &&
      !commitAttempted &&
      isTransactionUnsupportedError(err)
    ) {
      const fallbackCallbacks = [];
      const fallbackResult = await fn(null, (cb) =>
        fallbackCallbacks.push(cb),
      );
      for (const cb of fallbackCallbacks) cb();
      return fallbackResult;
    }

    throw err;
  } finally {
    session.endSession();
  }
}

module.exports = { withTransaction, isTransactionUnsupportedError };
