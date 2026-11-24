export const fastFilter = (code: string): boolean => {
  if (!code.includes('<')) {
    return false;
  }
  // Substrings such as CSS "important" must not trigger an expensive parse.
  if (!/\bimport\b/.test(code)) {
    return false;
  }
  return true;
};
