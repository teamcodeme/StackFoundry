// Looks after the indexes of the service from outside, in an Elasticsearch server.

/** What http://user:password@host:port says about a server. The indexes of one run begin with `prefix`. */
export function searchAt(address, prefix) {
  return { url: address, prefix };
}

/** The settings with which a service uses the server: a change can be found at once. */
export const searchSettings = ({ url, prefix }) =>
  ({ SEARCH_URL: url, SEARCH_INDEX_PREFIX: prefix, SEARCH_REFRESH: 'true', SEARCH_INDEXER_INTERVAL_MS: '50' });

/** Removes the index of an entity, as if the server had lost it. */
export async function dropIndex(search, entity) {
  const { origin, username, password } = new URL(search.url);
  const credentials = Buffer.from(`${decodeURIComponent(username)}:${decodeURIComponent(password)}`).toString('base64');
  const answer = await fetch(`${origin}/${search.prefix}-${entity.kebab}`, { method: 'DELETE', headers: { authorization: `Basic ${credentials}` } });
  if (!answer.ok && answer.status !== 404) throw new Error(`The index of ${entity.name} is still there: ${answer.status} ${await answer.text()}`);
}
