import { TestBed } from '@angular/core/testing';
import { PLATFORM_ID } from '@angular/core';
import { DbService } from './db.service';
import { DiscService } from './disc.service';
import { Disc, MainStatType, SubStatType } from '../models/disc.model';
import { DiscSlot } from '../models/agent.model';

/**
 * These run against the test browser's real IndexedDB (a throwaway profile,
 * not anyone's real browser data), to prove what the mocked specs cannot:
 * that a batch of discs is saved all-or-nothing, so a failed import never
 * leaves half a file written to the database.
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

/** A disc the database cannot store: a function cannot be saved to IndexedDB. */
function unsavableDisc(uid: string): Disc {
  return { ...disc({ uid }), broken: () => 'not storable' } as unknown as Disc;
}

async function storedUids(db: DbService): Promise<string[]> {
  return (await db.discs.toArray()).map(d => d.uid).sort();
}

describe('DbService (real IndexedDB)', () => {
  let db: DbService;

  beforeEach(async () => {
    TestBed.configureTestingModule({});
    db = TestBed.inject(DbService);
    await db.discs.clear();
  });

  afterEach(async () => {
    await db.discs.clear();
  });

  describe('putDiscs', () => {
    it('saves every disc in the batch', async () => {
      await db.putDiscs([disc({ uid: 'a' }), disc({ uid: 'b' }), disc({ uid: 'c' })]);

      expect(await storedUids(db)).toEqual(['a', 'b', 'c']);
    });

    it('overwrites a stored disc with the same uid', async () => {
      await db.putDiscs([disc({ uid: 'a', level: 9 })]);

      await db.putDiscs([disc({ uid: 'a', level: 15 })]);

      expect((await db.discs.get('a'))!.level).toBe(15);
      expect(await db.discs.count()).toBe(1);
    });

    it('saves none of the batch when one disc fails', async () => {
      await db.putDiscs([disc({ uid: 'kept', level: 9 })]);

      await expectAsync(db.putDiscs([
        disc({ uid: 'new1' }),
        disc({ uid: 'kept', level: 15 }),
        unsavableDisc('bad'),
        disc({ uid: 'new2' }),
      ])).toBeRejected();

      // Nothing from the failed batch got in, and the earlier disc is untouched
      expect(await storedUids(db)).toEqual(['kept']);
      expect((await db.discs.get('kept'))!.level).toBe(9);
    });
  });

  describe('clearDiscs', () => {
    it('deletes every disc', async () => {
      await db.putDiscs([disc({ uid: 'a' }), disc({ uid: 'b' })]);

      await db.clearDiscs();

      expect(await db.discs.count()).toBe(0);
    });
  });
});

describe('DiscService import (real IndexedDB)', () => {
  let db: DbService;
  let service: DiscService;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [{ provide: PLATFORM_ID, useValue: 'browser' }],
    });
    db = TestBed.inject(DbService);
    await db.discs.clear();
    await db.putDiscs([disc({ uid: 'mine', level: 9 })]);

    service = TestBed.inject(DiscService);
    // Wait for the service to finish loading the inventory from the database
    for (let i = 0; i < 50 && service.getDiscs().length === 0; i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  });

  afterEach(async () => {
    await db.discs.clear();
  });

  it('loads the stored inventory', () => {
    expect(service.getDiscs().map(d => d.uid)).toEqual(['mine']);
  });

  it('saves a file\'s discs to the database and the inventory', async () => {
    await service.importDiscs([disc({ uid: 'mine', level: 15 }), disc({ uid: 'new' })]);

    expect(await storedUids(db)).toEqual(['mine', 'new']);
    expect((await db.discs.get('mine'))!.level).toBe(15);
    expect(service.getDiscById('mine')!.level).toBe(15);
  });

  it('a failed batch changes neither the database nor the inventory', async () => {
    await expectAsync(service.importDiscs([
      disc({ uid: 'mine', level: 15 }),
      disc({ uid: 'new' }),
      unsavableDisc('bad'),
    ])).toBeRejected();

    expect(await storedUids(db)).toEqual(['mine']);
    expect((await db.discs.get('mine'))!.level).toBe(9);
    expect(service.getDiscs().map(d => d.uid)).toEqual(['mine']);
    expect(service.getDiscById('mine')!.level).toBe(9);
  });

  it('clearing the inventory empties the database too', async () => {
    await service.clearAllDiscs();

    expect(await db.discs.count()).toBe(0);
    expect(service.getDiscs()).toEqual([]);
  });
});
