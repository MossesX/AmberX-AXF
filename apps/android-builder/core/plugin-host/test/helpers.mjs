import { createHost, createProjectStore } from '../index.mjs';

export const manifest = (id, extra = {}) => ({ id, name: `Plugin ${id}`, version: '1.0.0', contributes: {}, ...extra });

export const builtin = (id, register, extra = {}, more = {}) => ({
  manifest: manifest(id, extra),
  module: { register },
  ...more,
});

export function hostWithProject(doc = {}, options = {}) {
  return createHost({ project: createProjectStore(doc), ...options });
}

/** A stand-in for a DOM element; the host never touches it. */
export const el = () => ({ children: [], textContent: '' });

export const errorsOf = (host, plugin) => host.diagnostics.list({ plugin, level: 'error' });
