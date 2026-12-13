import { TestBed } from '@angular/core/testing';
import { PLATFORM_ID } from '@angular/core';
import { DiscService } from './disc.service';
import { DbService } from './db.service';
import { Disc, MainStatType, SubStatType } from '../models/disc.model';
import { DiscSlot } from '../models/agent.model';

/**
 * Import saves discs with importDiscs, in one batch: a disc you already have
 * is replaced by the file's version, a new one is added. Clearing the inventory is one bulk
 * delete rather than one delete per disc.
 */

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

describe('DiscService', () => {
  let service: DiscService;
  let db: jasmine.SpyObj<DbService>;

  async function createWith(stored: Disc[]): Promise<void> {
    db = jasmine.createSpyObj<DbService>('DbService', [
      'getAllDiscs', 'putDiscs', 'clearDiscs', 'deleteDisc', 'updateDisc', 'addDisc',
    ]);
    db.getAllDiscs.and.resolveTo(stored);
    db.putDiscs.and.resolveTo();
    db.clearDiscs.and.resolveTo();

    TestBed.configureTestingModule({
      providers: [
        { provide: PLATFORM_ID, useValue: 'browser' },
        { provide: DbService, useValue: db },
      ],
    });
    service = TestBed.inject(DiscService);
    // Let the constructor's load from the database finish
    await new Promise(resolve => setTimeout(resolve));
  }

  describe('importDiscs', () => {
    it('adds discs you do not have', async () => {
      await createWith([disc({ uid: 'mine' })]);

      await service.importDiscs([disc({ uid: 'new1' }), disc({ uid: 'new2' })]);

      expect(service.getDiscs().map(d => d.uid)).toEqual(['mine', 'new1', 'new2']);
      expect(service.getDiscById('new2')).toBeDefined();
    });

    it('replaces a disc you already have with the version in the file', async () => {
      await createWith([disc({ uid: 'mine', level: 9 })]);

      await service.importDiscs([disc({ uid: 'mine', level: 15 })]);

      expect(service.getDiscs().length).toBe(1);
      expect(service.getDiscById('mine')!.level).toBe(15);
    });

    it('writes the database once and tells subscribers once, however many discs', async () => {
      await createWith([]);
      const emissions: number[] = [];
      service.discs$.subscribe(d => emissions.push(d.length));
      emissions.length = 0;

      const many = Array.from({ length: 300 }, (_, i) => disc({ uid: `d${i}` }));
      await service.importDiscs(many);

      expect(db.putDiscs).toHaveBeenCalledTimes(1);
      expect(emissions).toEqual([300]);
    });

    it('keeps one copy when the file lists the same disc twice', async () => {
      await createWith([]);

      await service.importDiscs([disc({ uid: 'x', level: 3 }), disc({ uid: 'x', level: 15 })]);

      expect(service.getDiscs().length).toBe(1);
      expect(service.getDiscById('x')!.level).toBe(15);
    });

    it('leaves the inventory unchanged when the database write fails', async () => {
      await createWith([disc({ uid: 'mine', level: 9 })]);
      db.putDiscs.and.rejectWith(new Error('Storage full'));

      await expectAsync(service.importDiscs([disc({ uid: 'mine', level: 15 }), disc({ uid: 'new' })])).toBeRejected();

      expect(service.getDiscs().length).toBe(1);
      expect(service.getDiscById('mine')!.level).toBe(9);
    });

    it('does nothing for an empty list', async () => {
      await createWith([disc({ uid: 'mine' })]);

      await service.importDiscs([]);

      expect(db.putDiscs).not.toHaveBeenCalled();
    });
  });

  describe('clearAllDiscs', () => {
    it('clears the database in one operation and empties the inventory', async () => {
      await createWith([disc({ uid: 'a' }), disc({ uid: 'b' }), disc({ uid: 'c' })]);

      await service.clearAllDiscs();

      expect(db.clearDiscs).toHaveBeenCalledTimes(1);
      expect(db.deleteDisc).not.toHaveBeenCalled();
      expect(service.getDiscs()).toEqual([]);
      expect(service.getDiscById('a')).toBeUndefined();
    });
  });
});
