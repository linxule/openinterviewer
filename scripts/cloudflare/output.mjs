// Adapt OpenNext's checked bundle to Cloudflare Build Output without rebuilding it.
import { cp, mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { parseJsonc, readJsonc, ROOT } from './lib.mjs';
import { bindings, exports, triggers } from 'cf/config';
import { convertToWranglerConfig, resolveAndParseConfig } from '@cloudflare/config';
import { getWorkerBundleDir, writeAssets, writeRootConfig, writeWorkerConfig } from '@cloudflare/build-output-utils';

export function deploymentConfig(install) {
  const env = Object.fromEntries(Object.entries(install.vars).map(([key, value]) => [key, bindings.text(value)]));
  env[install.assets.binding] = bindings.assets();
  const declarations = {};
  for (const { name, class_name: className } of install.durable_objects.bindings) {
    env[name] = bindings.durableObject({ worker: install.name, exportName: className });
    declarations[className] = exports.durableObject({ storage: 'sqlite' });
  }
  if (install.ai) env[install.ai.binding] = bindings.ai();
  for (const { binding, queue } of install.queues.producers) env[binding] = bindings.queue({ name: queue });
  const events = install.queues.consumers.map((consumer) => triggers.queue({
    name: consumer.queue,
    maxBatchSize: consumer.max_batch_size,
    maxConcurrency: consumer.max_concurrency,
    maxRetries: consumer.max_retries,
    retryDelay: consumer.retry_delay,
    deadLetterQueue: consumer.dead_letter_queue,
  }));
  const domains = [];
  for (const route of install.routes ?? []) {
    if (route.custom_domain) domains.push({ hostname: route.pattern, production: true, previews: false });
    else events.push(triggers.fetch({ pattern: route.pattern ?? route, zone: route.zone_id ?? route.zone_name }));
  }
  const obs = install.observability;
  return {
    accountId: install.account_id,
    worker: {
      name: install.name,
      entrypoint: install.main,
      compatibilityDate: install.compatibility_date,
      compatibilityFlags: install.compatibility_flags,
      workersDev: install.workers_dev,
      previewUrls: install.preview_urls,
      observability: {
        enabled: obs.enabled,
        headSamplingRate: obs.head_sampling_rate,
        redactQueryString: obs.redact_query_string,
        logs: { enabled: obs.logs.enabled, invocationLogs: obs.logs.invocation_logs },
        traces: obs.traces,
      },
      exports: declarations,
      env,
      ...(domains.length ? { domains } : {}),
      triggers: events,
    },
  };
}

// Installer files are portable cf modules containing a JSON literal only.
// Never execute a file supplied through --install or a CI variable.
export function readProfile(file) {
  const text = readFileSync(file, 'utf8').trim();
  if (!text.startsWith('export default ')) return parseJsonc(text);
  const native = JSON.parse(text.slice('export default '.length).replace(/;$/, ''));
  const config = convertToWranglerConfig(native);
  const template = readJsonc(path.join(ROOT, 'wrangler.jsonc'));
  config.assets.directory = template.assets.directory;
  config.migrations = template.migrations;
  delete config.exports;
  for (const binding of config.durable_objects.bindings) {
    if (binding.script_name === config.name) delete binding.script_name;
  }
  if (!isDeepStrictEqual(native, JSON.parse(JSON.stringify(deploymentConfig(config))))) {
    throw new Error('Unsupported or inconsistent native installation configuration');
  }
  return config;
}

export function profileText(config) {
  return `export default ${JSON.stringify(deploymentConfig(config), null, 2)};\n`;
}

export async function writeDeploymentOutput(root, install, artifactDir, main) {
  const buildContext = { isPreview: false };
  const result = await resolveAndParseConfig(deploymentConfig(install), buildContext);
  if (!result.success) throw result.error;
  const { worker, ...settings } = result.data;
  const source = path.join(artifactDir, 'worker');
  const bundle = getWorkerBundleDir(root);
  const modules = {};
  for (const entry of await readdir(source, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || entry.name.endsWith('.map') || entry.name === 'README.md') continue;
    const file = path.join(entry.parentPath, entry.name);
    const name = path.relative(source, file).split(path.sep).join('/');
    const type = { '.js': 'esm', '.mjs': 'esm', '.wasm': 'wasm' }[path.extname(name)];
    if (!type) throw new Error('Unsupported Worker module: ' + name);
    modules[name] = { type };
    await mkdir(path.dirname(path.join(bundle, name)), { recursive: true });
    await cp(file, path.join(bundle, name));
  }
  await writeRootConfig({ root, settings, buildContext });
  await writeWorkerConfig({ root, config: worker, manifest: { type: 'complete', mainModule: main, modules } });
  await writeAssets({ root, sourceDirectory: path.join(artifactDir, 'assets') });
}
