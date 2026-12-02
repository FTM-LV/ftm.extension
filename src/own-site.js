// Runs just before content.js on a person's own automatic site (the
// background registers the two together). It only tells the page script that
// it was started by that registration, so that it reads the page as on an
// automatic site; content.js removes the mark at once.
globalThis.__ftmOwnSite = true;
