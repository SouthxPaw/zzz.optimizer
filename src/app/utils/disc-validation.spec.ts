import { getDiscValidationErrors, hasValidationErrors } from './disc-validation';
import { Disc, MainStatType, SubStatType } from '../models/disc.model';
import { DiscSlot } from '../models/agent.model';

function disc(overrides: Partial<Disc> = {}): Disc {
  return {
    uid: 'disc-1',
    slot: 'Drive4' as DiscSlot,
    set: 'Woodpecker Electro',
    rarity: 'S',
    level: 15,
    mainStat: { type: 'CRIT_DMG' as MainStatType, value: 48 },
    subStats: [],
    lock: false,
    ...overrides,
  };
}

function sub(type: string, value: number) {
  return { type: type as SubStatType, value };
}

describe('disc-validation', () => {
  describe('typeless substats', () => {
    /**
     * The disc form always renders four substat rows and pads unused ones with
     * { type: '', value: '' }. A value typed into a row whose stat was never
     * picked used to persist that blank type, which matches no weight table
     * entry and is scored as a wasted stat - quietly lowering the build rating
     * for gear that is actually fine.
     */
    it('reports a substat saved without a stat type', () => {
      const d = disc({ subStats: [sub('', 112)] });

      expect(getDiscValidationErrors(d)).toEqual([
        '1 substat has no stat type selected',
      ]);
    });

    it('pluralises when several substats have no type', () => {
      const d = disc({ subStats: [sub('', 112), sub('', 15)] });

      expect(getDiscValidationErrors(d)).toEqual([
        '2 substats have no stat type selected',
      ]);
    });

    it('marks a disc with a typeless substat as invalid', () => {
      expect(hasValidationErrors(disc({ subStats: [sub('', 112)] }))).toBe(true);
    });

    it('accepts the same substat once its type is set', () => {
      const d = disc({ subStats: [sub('HP', 112)] });

      expect(getDiscValidationErrors(d)).toEqual([]);
      expect(hasValidationErrors(d)).toBe(false);
    });

    /**
     * Several typeless rows share the empty string, so a naive duplicate check
     * would also report them as duplicate substats. Only the missing-type error
     * should fire.
     */
    it('does not also report typeless substats as duplicates', () => {
      const errors = getDiscValidationErrors(
        disc({ subStats: [sub('', 112), sub('', 15), sub('CRIT_Rate', 9.6)] })
      );

      expect(errors.length).toBe(1);
      expect(errors[0]).toContain('no stat type selected');
    });
  });

  describe('existing rules still hold', () => {
    it('accepts a well-formed disc', () => {
      const d = disc({
        subStats: [sub('CRIT_Rate', 9.6), sub('HP', 112), sub('DEF%', 9.6), sub('PEN', 9)],
      });

      expect(getDiscValidationErrors(d)).toEqual([]);
    });

    it('reports duplicate substats', () => {
      const errors = getDiscValidationErrors(
        disc({ subStats: [sub('CRIT_Rate', 9.6), sub('CRIT_Rate', 7.2)] })
      );

      expect(errors.some(e => e.includes('Duplicate'))).toBe(true);
    });

    it('reports a main stat that also appears as a substat', () => {
      const errors = getDiscValidationErrors(
        disc({
          mainStat: { type: 'CRIT_DMG' as MainStatType, value: 48 },
          subStats: [sub('CRIT_DMG', 14.4)],
        })
      );

      expect(errors.some(e => e.includes('cannot be both'))).toBe(true);
    });

    it('accepts a disc with no substats at all', () => {
      expect(getDiscValidationErrors(disc({ subStats: [] }))).toEqual([]);
    });
  });
});
