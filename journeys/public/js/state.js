// App state and a tiny event bus.
export const state = {
  stations: [],
  stationByCrs: new Map(),
  view: { type: 'route' },
};
const bus = new EventTarget();
export const on = (name, fn) => bus.addEventListener(name, (e) => fn(e.detail));
export const emit = (name, detail) => bus.dispatchEvent(new CustomEvent(name, { detail }));
export const TRAKZ = `${location.origin}/map`;
