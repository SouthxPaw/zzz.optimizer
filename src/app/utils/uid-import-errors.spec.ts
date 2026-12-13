import { describeUidImportError, UidImportError, UID_IMPORT_MESSAGES } from './uid-import-errors';

describe('describeUidImportError', () => {
  it('passes a message that is already plain through unchanged', () => {
    const error = new UidImportError(UID_IMPORT_MESSAGES.notFound);

    expect(describeUidImportError(error, 'fetch')).toBe(UID_IMPORT_MESSAGES.notFound);
  });

  it('turns a failed download of the import tool into a refresh message', () => {
    const chunk = Object.assign(new Error('Loading chunk 123 failed.'), { name: 'ChunkLoadError' });
    const dynamic = new TypeError('Failed to fetch dynamically imported module: https://site/chunk-ABC.js');

    expect(describeUidImportError(chunk, 'fetch')).toBe(UID_IMPORT_MESSAGES.toolNotLoaded);
    expect(describeUidImportError(dynamic, 'fetch')).toBe(UID_IMPORT_MESSAGES.toolNotLoaded);
    // Firefox and Safari word it differently
    expect(describeUidImportError(new TypeError('error loading dynamically imported module'), 'fetch'))
      .toBe(UID_IMPORT_MESSAGES.toolNotLoaded);
    expect(describeUidImportError(new TypeError('Importing a module script failed.'), 'fetch'))
      .toBe(UID_IMPORT_MESSAGES.toolNotLoaded);
  });

  it('turns full browser storage into a storage message', () => {
    const quota = Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' });

    expect(describeUidImportError(quota, 'save')).toBe(UID_IMPORT_MESSAGES.storageFull);
  });

  it('never shows a raw database error when saving', () => {
    const dexie = Object.assign(new Error('ConstraintError: Key already exists in the object store.'), {
      name: 'ConstraintError',
    });

    expect(describeUidImportError(dexie, 'save')).toBe(UID_IMPORT_MESSAGES.saveFailed);
  });

  it('never shows a raw error while fetching or comparing', () => {
    expect(describeUidImportError(new TypeError("Cannot read properties of undefined (reading 'id')"), 'fetch'))
      .toBe(UID_IMPORT_MESSAGES.importFailed);
  });

  it('copes with things that are not errors at all', () => {
    expect(describeUidImportError(undefined, 'fetch')).toBe(UID_IMPORT_MESSAGES.importFailed);
    expect(describeUidImportError('oops', 'save')).toBe(UID_IMPORT_MESSAGES.saveFailed);
    expect(describeUidImportError({ status: 500 }, 'fetch')).toBe(UID_IMPORT_MESSAGES.importFailed);
  });
});
