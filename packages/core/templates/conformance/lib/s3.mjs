// A small client for S3-compatible servers, to look into the bucket of the service from outside.
import { createHash, createHmac } from 'node:crypto';

const digest = data => createHash('sha256').update(data).digest('hex');
const mac = (key, text) => createHmac('sha256', key).update(text).digest();

/** What http://key:secret@host:port says about a server; `bucket` need not exist yet. */
export function storageAt(address, bucket) {
  const { protocol, host, username, password } = new URL(address);
  return { endpoint: `${protocol}//${host}`, key: decodeURIComponent(username), secret: decodeURIComponent(password), bucket };
}

/** The settings with which a service uses the bucket. */
export const storageSettings = ({ endpoint, key, secret, bucket }) =>
  ({ STORAGE_ENDPOINT: endpoint, STORAGE_ACCESS_KEY_ID: key, STORAGE_SECRET_ACCESS_KEY: secret, STORAGE_BUCKET: bucket });

/** One request to the bucket, or to an object of it, with signature version 4. Keys may only hold letters, digits, - and /. */
async function call(storage, method, key = '', body = '') {
  const url = new URL(`/${storage.bucket}${key && `/${key}`}`, storage.endpoint);
  const time = new Date().toISOString().replace(/[-:]|\.\d+/g, '');
  const headers = { host: url.host, 'x-amz-content-sha256': digest(body), 'x-amz-date': time };
  const names = Object.keys(headers).join(';');
  const request = [method, url.pathname, '', ...Object.entries(headers).map(([name, value]) => `${name}:${value}`), '', names, headers['x-amz-content-sha256']].join('\n');
  const scope = [time.slice(0, 8), 'us-east-1', 's3', 'aws4_request'];
  const signature = createHmac('sha256', scope.reduce(mac, `AWS4${storage.secret}`)).update(['AWS4-HMAC-SHA256', time, scope.join('/'), digest(request)].join('\n')).digest('hex');
  const { host: _host, ...sent } = headers;
  const answer = await fetch(url, {
    method, body: body || undefined,
    headers: { ...sent, authorization: `AWS4-HMAC-SHA256 Credential=${storage.key}/${scope.join('/')}, SignedHeaders=${names}, Signature=${signature}` },
  });
  if (!answer.ok) throw new Error(`${method} ${url.pathname}: ${answer.status} ${await answer.text()}`);
}

export const createBucket = storage => call(storage, 'PUT');
export const deleteBucket = storage => call(storage, 'DELETE');
export const putObject = (storage, key, body) => call(storage, 'PUT', key, body);
export const deleteObject = (storage, key) => call(storage, 'DELETE', key);
