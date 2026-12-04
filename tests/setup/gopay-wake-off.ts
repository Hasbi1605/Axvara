// Nonaktifkan HTTP wake ke VPS produksi secara default selama Vitest berjalan
// agar suite test tidak menembak endpoint live dan memicu HTTP 401.
// tests/gopay-wake.test.ts menguji perilaku default via vi.stubEnv + mock fetch.
process.env.GOPAY_POLLER_WAKE_URL ??= "off";
