import '@testing-library/jest-dom';

const { loadDictionary } = await import('@openreel/i18n/translate');
await Promise.all((["zh-CN", "vi", "tr", "fr", "cs"] as const).map(loadDictionary));

class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}

Object.defineProperty(globalThis, 'ResizeObserver', {
  writable: true,
  value: ResizeObserverMock,
});
