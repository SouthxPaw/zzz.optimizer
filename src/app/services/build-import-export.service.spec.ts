import { TestBed } from '@angular/core/testing';
import { PLATFORM_ID } from '@angular/core';
import { BuildImportExportService } from './build-import-export.service';
import { BuildService } from './build.service';
import { DiscService } from './disc.service';
import { DiscLoadoutService } from './disc-loadout.service';
import { Disc, MainStatType, SubStatType } from '../models/disc.model';
import { DiscSlot } from '../models/agent.model';
import { BehaviorSubject } from 'rxjs';

/**
 * Export files from 3.1 on carry a checksum, so a file edited or damaged after
 * export is refused. Older files have none and must still import, so existing
 * backups keep working.
 */

const LOADOUT_KEY = 'zzz-optimizer-disc-loadouts';

function disc(overrides: Partial<Disc> = {}): Disc {
  return {
    uid: 'disc-1',
    slot: 'Drive1' as DiscSlot,
    set: 'Woodpecker Electro',
    rarity: 'S',
    level: 15,
    mainStat: { type: 'HP' as MainStatType, value: 2200 },
    subStats: [{ type: 'CRIT_Rate' as SubStatType, value: 9.6 }],
    lock: false,
    ...overrides,
  };
}

function build(): any {
  return { id: 'build-1', agentId: '1601', name: 'Test', equippedDiscs: {} };
}

function loadout(id: string, overrides: any = {}): any {
  return {
    id,
    name: `Loadout ${id}`,
    equippedDiscs: { Drive1: disc() },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

/** A file as an older (pre-3.1) version of the app would have written it. */
function oldExport(version: string, overrides: any = {}): string {
  return JSON.stringify({
    version,
    exportDate: '2026-01-01T00:00:00.000Z',
    builds: [build()],
    discs: [disc()],
    loadouts: [loadout('old', { agentId: '1601' })],
    ...overrides,
  }, null, 2);
}

describe('BuildImportExportService', () => {
  let service: BuildImportExportService;
  let loadouts: DiscLoadoutService;
  let buildService: jasmine.SpyObj<BuildService>;
  let discService: jasmine.SpyObj<DiscService>;
  let selectedBuild$: BehaviorSubject<any>;

  beforeEach(() => {
    localStorage.removeItem(LOADOUT_KEY);

    buildService = jasmine.createSpyObj<BuildService>('BuildService', [
      'getAllBuilds', 'clearAllBuilds', 'importBuild', 'recalculateAllBuilds', 'selectBuild',
    ]);
    selectedBuild$ = new BehaviorSubject<any>(null);
    (buildService as any).selectedBuild$ = selectedBuild$;
    buildService.getAllBuilds.and.resolveTo([build()]);
    buildService.clearAllBuilds.and.resolveTo();
    buildService.importBuild.and.resolveTo();
    buildService.recalculateAllBuilds.and.resolveTo();

    discService = jasmine.createSpyObj<DiscService>('DiscService', [
      'getAllDiscs', 'clearAllDiscs', 'importDiscs',
    ]);
    discService.getAllDiscs.and.resolveTo([disc()]);
    discService.clearAllDiscs.and.resolveTo();
    discService.importDiscs.and.resolveTo();

    TestBed.configureTestingModule({
      providers: [
        { provide: PLATFORM_ID, useValue: 'browser' },
        { provide: BuildService, useValue: buildService },
        { provide: DiscService, useValue: discService },
      ],
    });
    service = TestBed.inject(BuildImportExportService);
    loadouts = TestBed.inject(DiscLoadoutService);
  });

  afterEach(() => localStorage.removeItem(LOADOUT_KEY));

  async function exportWithLoadouts(count: number): Promise<string> {
    loadouts.importLoadoutList(Array.from({ length: count }, (_, i) => loadout(`e${i}`)));
    return service.exportBuilds();
  }

  describe('checksum', () => {
    it('writes version 3.1 and a checksum', async () => {
      const data = JSON.parse(await service.exportBuilds());

      expect(data.version).toBe('3.1');
      expect(typeof data.checksum).toBe('string');
      expect(data.checksum.length).toBeGreaterThan(0);
    });

    it('imports its own export unchanged', async () => {
      const file = await exportWithLoadouts(2);

      const result = await service.importBuilds(file, true);

      expect(result.success).toBeTrue();
      expect(result.loadoutsImported).toBe(2);
    });

    it('refuses an export with a loadout name edited', async () => {
      const file = await exportWithLoadouts(1);
      const edited = file.replace('"Loadout e0"', '"Loadout e0 edited"');
      expect(edited).not.toBe(file);

      const result = await service.importBuilds(edited);

      expect(result.success).toBeFalse();
      expect(result.message).toContain('changed after it was exported');
      expect(discService.importDiscs).not.toHaveBeenCalled();
      expect(buildService.importBuild).not.toHaveBeenCalled();
    });

    it('refuses an export with a stat value edited', async () => {
      const file = await service.exportBuilds();
      const edited = file.replace('2200', '9999');

      const result = await service.importBuilds(edited);

      expect(result.success).toBeFalse();
    });

    it('refuses a 3.1 export with its checksum removed', async () => {
      const data = JSON.parse(await service.exportBuilds());
      delete data.checksum;

      const result = await service.importBuilds(JSON.stringify(data));

      expect(result.success).toBeFalse();
      expect(result.message).toContain('changed after it was exported');
    });

    it('does not depend on the file\'s formatting', async () => {
      const compact = JSON.stringify(JSON.parse(await service.exportBuilds()));

      const result = await service.importBuilds(compact);

      expect(result.success).toBeTrue();
    });
  });

  describe('older exports', () => {
    for (const version of ['1.0', '2.0', '3.0']) {
      it(`imports a ${version} file with no checksum`, async () => {
        const result = await service.importBuilds(oldExport(version), true);

        expect(result.success).toBeTrue();
        expect(result.buildsImported).toBe(1);
        expect(result.discsImported).toBe(1);
      });
    }

    it('imports loadouts that still carry an agentId', async () => {
      const result = await service.importBuilds(oldExport('3.0'), true);

      expect(result.loadoutsImported).toBe(1);
      expect(loadouts.getAllLoadouts().map(l => l.id)).toEqual(['old']);
    });

    it('refuses a file from a newer version', async () => {
      const result = await service.importBuilds(oldExport('9.0'));

      expect(result.success).toBeFalse();
    });
  });

  describe('broken files', () => {
    it('refuses text that is not JSON', async () => {
      const result = await service.importBuilds('{ not json');

      expect(result.success).toBeFalse();
      expect(result.message).toContain('Import failed');
    });

    it('refuses a loadout entry that is null', async () => {
      const result = await service.importBuilds(oldExport('3.0', { loadouts: [null] }));

      expect(result.success).toBeFalse();
    });

    it('refuses a loadout whose name is not text', async () => {
      const file = oldExport('3.0', { loadouts: [loadout('bad', { name: { evil: true } })] });

      const result = await service.importBuilds(file);

      expect(result.success).toBeFalse();
    });

    it('refuses a loadout whose name is blank', async () => {
      const file = oldExport('3.0', { loadouts: [loadout('bad', { name: '   ' })] });

      const result = await service.importBuilds(file);

      expect(result.success).toBeFalse();
    });

    it('refuses a loadout whose disc is null', async () => {
      const file = oldExport('3.0', { loadouts: [loadout('bad', { equippedDiscs: { Drive1: null } })] });

      const result = await service.importBuilds(file);

      expect(result.success).toBeFalse();
      expect(result.message).toContain('invalid disc');
    });

    it('refuses a loadout whose disc has no uid', async () => {
      const { uid, ...noUid } = disc();
      const file = oldExport('3.0', { loadouts: [loadout('bad', { equippedDiscs: { Drive1: noUid } })] });

      const result = await service.importBuilds(file);

      expect(result.success).toBeFalse();
    });

    it('refuses a loadout whose discs are a list instead of slots', async () => {
      const file = oldExport('3.0', { loadouts: [loadout('bad', { equippedDiscs: [disc()] })] });

      const result = await service.importBuilds(file);

      expect(result.success).toBeFalse();
    });

    it('imports a loadout with no createdAt and gives it a valid date', async () => {
      const { createdAt, ...noDate } = loadout('nodate');
      const file = oldExport('3.0', { loadouts: [noDate] });

      const result = await service.importBuilds(file, true);

      expect(result.success).toBeTrue();
      const imported = loadouts.getAllLoadouts().find(l => l.id === 'nodate')!;
      expect(isNaN(imported.createdAt.getTime())).toBeFalse();
    });
  });

  describe('failed saves', () => {
    const storageError = () => Object.assign(new Error('Storage full'), { name: 'QuotaExceededError' });

    function fileWith(discUids: string[], loadoutIds: string[] = []): string {
      return oldExport('3.0', {
        discs: discUids.map(uid => disc({ uid })),
        loadouts: loadoutIds.map(id => loadout(id)),
      });
    }

    /** The file's batch fails to save; putting back your own discs works. */
    function failFileDiscs(): void {
      discService.importDiscs.and.callFake(async (discs: Disc[]) => {
        if (discs.some(d => d.uid.startsWith('new'))) throw storageError();
      });
    }

    /** uids of the last batch of discs saved */
    function lastDiscBatch(): string[] {
      return discService.importDiscs.calls.mostRecent().args[0].map((d: Disc) => d.uid);
    }

    beforeEach(() => {
      discService.getAllDiscs.and.resolveTo([disc({ uid: 'mine' })]);
      loadouts.restoreLoadouts([loadout('myLoadout') as any]);
    });

    it('replace: discs that will not save undo the import and restore the old data', async () => {
      failFileDiscs();

      const result = await service.importBuilds(fileWith(['new1', 'new2', 'new3'], ['newL']), true);

      expect(result.success).toBeFalse();
      // The batch is all-or-nothing, so all three count as not saved
      expect(result.message).toContain('3 discs could not be saved');
      expect(result.message).toContain('previous data was restored');
      // Cleared once for the import and once more to undo it
      expect(discService.clearAllDiscs).toHaveBeenCalledTimes(2);
      expect(buildService.clearAllBuilds).toHaveBeenCalledTimes(2);
      expect(lastDiscBatch()).toEqual(['mine']);
      expect(buildService.importBuild.calls.mostRecent().args[0].id).toBe('build-1');
      expect(loadouts.getAllLoadouts().map(l => l.id)).toEqual(['myLoadout']);
    });

    it('replace: a failed import puts back the build you had selected', async () => {
      selectedBuild$.next(build());
      failFileDiscs();

      await service.importBuilds(fileWith(['new1']), true);

      expect(buildService.selectBuild).toHaveBeenCalledWith(jasmine.objectContaining({ id: 'build-1' }));
    });

    it('replace: a build that will not save undoes the import', async () => {
      let call = 0;
      buildService.importBuild.and.callFake(async () => {
        // First call is the import, later calls are the restore
        if (call++ === 0) throw storageError();
      });

      const result = await service.importBuilds(fileWith(['new1']), true);

      expect(result.success).toBeFalse();
      expect(result.message).toContain('1 build could not be saved');
      expect(result.message).toContain('previous data was restored');
    });

    it('replace: loadouts that will not save undo the import', async () => {
      const realSetItem = Storage.prototype.setItem;
      spyOn(localStorage, 'setItem').and.callFake((key: string, value: string) => {
        if (key === LOADOUT_KEY && value.includes('"newL"')) throw storageError();
        realSetItem.call(localStorage, key, value);
      });

      const result = await service.importBuilds(fileWith(['new1'], ['newL']), true);

      expect(result.success).toBeFalse();
      expect(result.message).toContain('the loadouts could not be saved');
      expect(loadouts.getAllLoadouts().map(l => l.id)).toEqual(['myLoadout']);
      expect(JSON.parse(localStorage.getItem(LOADOUT_KEY)!).map((l: any) => l.id)).toEqual(['myLoadout']);
    });

    it('replace: says so when the old data cannot be put back either', async () => {
      discService.importDiscs.and.rejectWith(storageError());

      const result = await service.importBuilds(fileWith(['new1']), true);

      expect(result.success).toBeFalse();
      expect(result.message).toContain('could not be fully restored');
      expect(result.message).toContain('backup');
    });

    it('replace: an unexpected error after clearing also restores the old data', async () => {
      spyOn(loadouts, 'importLoadoutList').and.throwError(new Error('Unexpected'));

      const result = await service.importBuilds(fileWith(['new1'], ['newL']), true);

      expect(result.success).toBeFalse();
      expect(result.message).toContain('Unexpected');
      expect(lastDiscBatch()).toEqual(['mine']);
      expect(loadouts.getAllLoadouts().map(l => l.id)).toEqual(['myLoadout']);
    });

    it('merge: saves every disc in the file in one batch', async () => {
      const result = await service.importBuilds(fileWith(['mine', 'new1']));

      expect(result.success).toBeTrue();
      expect(result.discsImported).toBe(2);
      expect(discService.importDiscs).toHaveBeenCalledTimes(1);
      expect(lastDiscBatch()).toEqual(['mine', 'new1']);
      expect(discService.clearAllDiscs).not.toHaveBeenCalled();
    });

    it('merge: a real save failure is reported, and nothing is deleted', async () => {
      failFileDiscs();

      const result = await service.importBuilds(fileWith(['new1', 'new2']));

      expect(result.success).toBeFalse();
      expect(result.message).toContain('only partly finished');
      expect(result.message).toContain('existing data was kept');
      expect(discService.clearAllDiscs).not.toHaveBeenCalled();
      expect(buildService.clearAllBuilds).not.toHaveBeenCalled();
    });

    it('merge: loadouts that will not save leave the list as it was', async () => {
      spyOn(localStorage, 'setItem').and.throwError(storageError());

      const result = await service.importBuilds(fileWith([], ['newL']));

      expect(result.success).toBeFalse();
      expect(loadouts.getAllLoadouts().map(l => l.id)).toEqual(['myLoadout']);
    });
  });

  describe('loadout limit on import', () => {
    it('stops at the limit and says how many were skipped', async () => {
      loadouts.importLoadoutList(Array.from({ length: 48 }, (_, i) => loadout(`have${i}`)));
      const incoming = Array.from({ length: 5 }, (_, i) => loadout(`new${i}`));

      const result = await service.importBuilds(oldExport('3.0', { loadouts: incoming }));

      expect(result.success).toBeTrue();
      expect(result.loadoutsImported).toBe(2);
      expect(result.message).toContain('3 loadout(s) skipped');
      expect(loadouts.getAllLoadouts().length).toBe(50);
    });

    it('re-importing your own full export skips nothing', async () => {
      const file = await exportWithLoadouts(50);

      const result = await service.importBuilds(file);

      expect(result.success).toBeTrue();
      expect(result.message).not.toContain('skipped');
      expect(loadouts.getAllLoadouts().length).toBe(50);
    });

    it('replace mode keeps the first 50 of a bigger file', async () => {
      const incoming = Array.from({ length: 60 }, (_, i) => loadout(`f${i}`));

      const result = await service.importBuilds(oldExport('3.0', { loadouts: incoming }), true);

      expect(result.loadoutsImported).toBe(50);
      expect(loadouts.getAllLoadouts()[49].id).toBe('f49');
    });
  });
});
