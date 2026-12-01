// Replace fetch only in the installer CLI, not in the simulated Wrangler or deploy.
import { fixtureFetch } from '../helpers.mjs';

const file = process.env.FAKE_FETCH_STATE;
if (!file) throw new Error('FAKE_FETCH_STATE is not set');
globalThis.fetch = async (input, init) => fixtureFetch(file, input, init);
