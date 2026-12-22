// Escape regex characters so user search text can't break or slow a $regex query.
export const escapeRegex = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
