/**
 * Messages shown when importing builds from a UID fails.
 *
 * Users see one of a fixed set of plain messages, never an HTTP status, a
 * browser or database error, or text passed through from the profile service.
 * The raw error is still logged to the console for debugging.
 *
 * Kept outside the lazily loaded Enka services so the character tab can use
 * it without pulling those services into the main bundle.
 */

export const UID_IMPORT_MESSAGES = {
  notConfigured: 'Importing from a UID isn\'t available right now. Please try again later.',
  offline: 'Couldn\'t connect. Check your internet connection, and if you use an ad blocker, ' +
    'allow this site, then try again.',
  badUid: 'That doesn\'t look like a UID. A UID is only numbers, usually 8 to 10 digits, ' +
    'shown in the bottom right of the in-game menu.',
  refused: 'The profile service turned the request down. Please try again later, ' +
    'and report it if it keeps happening.',
  notFound: 'No profile found for that UID. Check the number, and make sure your profile ' +
    'is set to public in the game\'s settings.',
  maintenance: 'The game is down for maintenance, so profiles can\'t be read right now. ' +
    'Please try again once maintenance is over.',
  tooManyImports: 'Too many imports in a short time. Please wait a minute and try again.',
  serviceBusy: 'The profile service is busy right now. Please wait a minute or two and try again.',
  serviceDown: 'The profile service isn\'t responding right now. Please try again in a few minutes.',
  unreadable: 'Your profile was found, but it couldn\'t be read. This can happen right after ' +
    'a game update. Please try again later, and report it if it keeps happening.',
  fetchFailed: 'Something went wrong while fetching that profile. Please try again, ' +
    'and report it if it keeps happening.',
  toolNotLoaded: 'Couldn\'t load the import tool. Check your internet connection and refresh the page.',
  storageFull: 'Your browser storage is full, so the builds couldn\'t be saved. ' +
    'Free up some space and try again.',
  saveFailed: 'The builds couldn\'t be saved. Please try again, and report it if it keeps happening.',
  savedButNotShown: 'Your builds were imported, but the page couldn\'t refresh to show them. ' +
    'Reload the page to see them.',
  importFailed: 'Something went wrong while importing. Please try again, ' +
    'and report it if it keeps happening.',
} as const;

/** An error whose message is already one of the messages above. */
export class UidImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UidImportError';
  }
}

/**
 * Pick the message for a failed UID import.
 *
 * stage says what was happening: 'fetch' covers loading the import tool,
 * fetching the profile and comparing builds; 'save' covers writing the
 * imported builds.
 */
export function describeUidImportError(error: unknown, stage: 'fetch' | 'save'): string {
  if (error instanceof UidImportError) {
    return error.message;
  }

  const name = (error as { name?: string } | null)?.name ?? '';
  const message = String((error as { message?: string } | null)?.message ?? '');

  // A lazily loaded part of the site failed to download: offline, or the
  // site was updated and the old file is gone. Each browser words it
  // differently: Chrome "Failed to fetch dynamically imported module",
  // Firefox "error loading dynamically imported module", Safari "Importing a
  // module script failed".
  if (name === 'ChunkLoadError' ||
    /dynamically imported module|Loading chunk|Importing a module script failed/i.test(message)) {
    return UID_IMPORT_MESSAGES.toolNotLoaded;
  }

  if (name === 'QuotaExceededError' || /quota/i.test(message)) {
    return UID_IMPORT_MESSAGES.storageFull;
  }

  return stage === 'save' ? UID_IMPORT_MESSAGES.saveFailed : UID_IMPORT_MESSAGES.importFailed;
}
