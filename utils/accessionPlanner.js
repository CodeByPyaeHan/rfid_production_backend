// candidates: [{ label, title, bookId, accession: string|null, doc }]
// owners:     Map<accession, { bookId: string, deleted: boolean }>   (DB ထဲ ရှိပြီးသား copy)
// policy:     "renumber" | "skip"
function planCopies({ candidates, owners, policy, nextAccession }) {
  const seen = new Map(); // ဒီ chunk ထဲ လက်ခံပြီးသား accession → bookId
  const plan = { insert: [], existing: [], skipped: [], renumbered: [] };
  const fresh = () => {
    let a;
    do {
      a = nextAccession();
    } while (owners.has(a) || seen.has(a));
    return a;
  };

  for (const c of candidates) {
    const bookId = String(c.bookId);
    const acc = c.accession;
    const legacyOf = (final) => (c.raw && c.raw !== final ? c.raw : undefined);
    if (!acc) {
      const a = fresh();
      seen.set(a, bookId);
      plan.insert.push({ ...c, accession: a });
      continue;
    }

    const owner = owners.get(acc);
    if (owner && owner.bookId === bookId) {
      plan.existing.push({ ...c, deleted: owner.deleted });
      continue;
    }
    if (!owner && seen.get(acc) === bookId) {
      plan.skipped.push({
        ...c,
        reason: `accession ${acc} is listed twice for this book in the file`,
      });
      continue;
    }
    if (!owner && !seen.has(acc)) {
      seen.set(acc, bookId);
      plan.insert.push({ ...c, legacy: legacyOf(acc) });
      continue;
    }

    if (policy === "skip") {
      plan.skipped.push({
        ...c,
        reason: `accession ${acc} already belongs to a different book`,
      });
      continue;
    }
    const a = fresh();
    seen.set(a, bookId);
    plan.renumbered.push({
      from: c.raw || acc,
      to: a,
      title: c.title,
      label: c.label,
    });
    plan.insert.push({ ...c, accession: a, legacy: legacyOf(a) });
  }
  return plan;
}

module.exports = { planCopies };
