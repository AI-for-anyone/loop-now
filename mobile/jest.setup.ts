// Shared Jest setup for mobile unit tests.
// Native modules that do not run in Node are mocked per-test or with safe defaults here.
jest.mock('expo-localization', () => ({
  getLocales: () => [{ languageTag: 'en-US', languageCode: 'en' }],
  useLocales: () => [{ languageTag: 'en-US', languageCode: 'en' }],
}))
