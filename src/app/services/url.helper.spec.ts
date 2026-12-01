import { normalizeServerBaseUrl } from './url.helper';

describe('normalizeServerBaseUrl', () => {
  it('debe retornar localhost por defecto cuando no hay IP', () => {
    expect(normalizeServerBaseUrl()).toBe('http://localhost/ecos-ionic');
    expect(normalizeServerBaseUrl('', '')).toBe('http://localhost/ecos-ionic');
  });

  it('debe limpiar protocolo duplicado y barras finales', () => {
    expect(normalizeServerBaseUrl('http://192.168.1.50/', '80')).toBe('http://192.168.1.50/ecos-ionic');
    expect(normalizeServerBaseUrl('192.168.1.50///', '')).toBe('http://192.168.1.50/ecos-ionic');
  });

  it('debe descartar puertos TCP inválidos (> 65535)', () => {
    expect(normalizeServerBaseUrl('192.168.1.50', '77777')).toBe('http://192.168.1.50/ecos-ionic');
    expect(normalizeServerBaseUrl('192.168.1.50:77777')).toBe('http://192.168.1.50/ecos-ionic');
  });

  it('debe conservar puertos TCP válidos distintos de 80 y 443', () => {
    expect(normalizeServerBaseUrl('192.168.1.50', '8080')).toBe('http://192.168.1.50:8080/ecos-ionic');
  });
});
