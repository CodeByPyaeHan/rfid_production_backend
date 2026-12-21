const { escapeRegex } = require(`../${process.env.FACADE_PATH}`);

const buildSearchFilter = (search, searchBy) => {
  const safeSearch = escapeRegex(search.trim());
  const fieldMap = {
    title: "title",
    author: "author",
    isbn: "isbn_number",
    call_number: "class_number",
    keyword: "keywords",
  };
  const field = fieldMap[searchBy];
  if (field) {
    return { [field]: { $regex: safeSearch, $options: "i" } };
  }
  return {
    $or: [
      { title: { $regex: safeSearch, $options: "i" } },
      { author: { $regex: safeSearch, $options: "i" } },
      { isbn_number: { $regex: safeSearch, $options: "i" } },
      { keywords: { $regex: safeSearch, $options: "i" } },
    ],
  };
};

function buildClassNumberFilter(classNumberQuery) {
  const prefix = String(classNumberQuery).trim();
  if (!/^\d{1,3}$/.test(prefix)) return null;
  return { class_number: { $regex: `^${prefix}` } };
}

const getPagination = (query) => {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(query.limit, 10) || 20));

  return { page, limit };
};

const buildLibrarianFilter = (query) => {
  const filter =
    query.includeDeleted === "true"
      ? { is_deleted: true }
      : { is_deleted: { $ne: true } };

  const search = query.search?.trim() || "";

  if (search) {
    Object.assign(filter, buildSearchFilter(search, query.search_by));
  }

  if (query.class_number) {
    const cn = buildClassNumberFilter(query.class_number);

    if (cn) {
      Object.assign(filter, cn);
    }
  }

  if (query.documentType) {
    filter.document_type = query.documentType;
  }

  if (query.loanPolicy) {
    filter.loan_policy = query.loanPolicy;
  }

  return filter;
};

module.exports = {
  buildSearchFilter,
  buildClassNumberFilter,
  getPagination,
  buildLibrarianFilter,
};
