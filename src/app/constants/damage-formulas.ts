/**
 * ZZZ Damage Calculation Formulas
 *
 * Source: https://github-wiki-see.page/m/Night-Sky-Studio/interknot-calculator/wiki/ZZZ-Formulas
 * Verified: 2026-01-13
 *
 * These formulas are used for damage estimation in the optimizer.
 * They provide approximate damage output to help compare builds.
 */

/**
 * Default enemy stats for damage calculations
 * Using a standardized enemy similar to Fribbels' approach
 */
export const STANDARD_ENEMY = {
  level: 90,
  baseDEF: 1000,
  defModifier: 1.0,        // No DEF buffs/debuffs
  attributeRES: 0.10,      // 10% resistance (typical)
  allTypeRES: 0.0,         // No universal resistance
};

/**
 * Status effect base damage multipliers (as % of ATK)
 */
export const STATUS_EFFECT_MULTIPLIERS = {
  BURN: 0.50,              // 50% ATK per tick
  SHOCK: 1.25,             // 125% ATK per proc
  SHATTER: 5.00,           // 500% ATK (Ice/Frost)
  ASSAULT: 7.13,           // 713% ATK (Physical)
  CORRUPTION: 0.625,       // 62.5% ATK per tick (Ether)
};

/**
 * Calculate the base damage before modifiers
 *
 * @param skillMultiplier - Motion value from skill (e.g., 2.5 for 250% ATK)
 * @param scalingStat - Primary scaling stat (typically ATK)
 * @param flatBonus - Flat damage bonuses
 * @returns Base damage value
 */
export function calculateBaseDamage(
  skillMultiplier: number,
  scalingStat: number,
  flatBonus: number = 0
): number {
  return (skillMultiplier * scalingStat) + flatBonus;
}

/**
 * Calculate average CRIT modifier
 *
 * Formula: 1 + (CRIT Rate × CRIT DMG)
 *
 * @param critRate - CRIT Rate as decimal (0.80 = 80%)
 * @param critDMG - CRIT DMG as decimal (1.50 = 150%)
 * @returns Average CRIT multiplier
 */
export function calculateCRITModifier(critRate: number, critDMG: number): number {
  return 1 + (critRate * critDMG);
}

/**
 * Calculate DEF modifier (damage reduction from enemy DEF)
 *
 * Formula: ATK / (ATK + Effective DEF)
 *
 * This is the correct ZZZ formula where ATK directly competes with DEF,
 * not the level coefficient approach used in some other games.
 *
 * @param ATK - Character's total ATK stat
 * @param enemyDEF - Enemy's effective DEF after PEN/reduction
 * @returns DEF modifier (0.0 - 1.0)
 */
export function calculateDEFModifier(ATK: number, enemyDEF: number): number {
  const effectiveDEF = Math.max(0, enemyDEF);
  if (ATK + effectiveDEF === 0) return 0;
  return ATK / (ATK + effectiveDEF);
}

/**
 * Calculate effective enemy DEF after DEF Shred and PEN
 *
 * Formula: Target DEF × (1 - DEF Shred%) × (1 - PEN Ratio%) - Flat PEN
 * DEF Shred and PEN stack multiplicatively, not additively.
 * (Cannot go below 0)
 *
 * @param baseDEF - Enemy's base DEF
 * @param defShred - DEF Shred as decimal (0.25 = 25% from debuffs like Nicole)
 * @param penRatio - PEN Ratio as decimal (0.30 = 30% from character stats)
 * @param flatPEN - Flat PEN value
 * @returns Effective DEF value
 */
export function calculateEffectiveDEF(
  baseDEF: number,
  defShred: number,
  penRatio: number,
  flatPEN: number = 0
): number {
  const effectiveDEF = (baseDEF * (1 - defShred) * (1 - penRatio)) - flatPEN;
  return Math.max(0, effectiveDEF);
}

/**
 * Calculate RES modifier (resistance reduction)
 *
 * Formula: 1 - (Attribute RES% + All Type RES% - RES Reduction% - RES PEN%)
 *
 * @param attributeRES - Enemy's elemental resistance (0.10 = 10%)
 * @param allTypeRES - Universal resistance (usually 0)
 * @param resReduction - RES reduction from debuffs (0.20 = 20%)
 * @param resPEN - RES penetration from character (0.15 = 15%)
 * @returns RES modifier
 */
export function calculateRESModifier(
  attributeRES: number,
  allTypeRES: number,
  resReduction: number,
  resPEN: number
): number {
  return 1 - (attributeRES + allTypeRES - resReduction - resPEN);
}

/**
 * Calculate damage% modifier from all sources
 *
 * Formula: 1 + Σ(DMG%)
 *
 * @param dmgBonuses - Array of damage% bonuses as decimals
 * @returns Total damage% modifier
 */
export function calculateDMGModifier(dmgBonuses: number[]): number {
  const totalBonus = dmgBonuses.reduce((sum, bonus) => sum + bonus, 0);
  return 1 + totalBonus;
}

/**
 * Calculate stun bonus modifier
 *
 * @param stunBonus - Stun bonus as decimal (0.20 = 20%)
 * @returns Stun modifier
 */
export function calculateStunModifier(stunBonus: number): number {
  return 1 + stunBonus;
}

/**
 * Calculate final damage output
 *
 * Formula: Base DMG × DMG% Mod × CRIT Mod × RES Mod × DEF Mod × Stun Mod × Dmg Taken
 *
 * @param baseDMG - Base damage before modifiers
 * @param critMod - CRIT modifier
 * @param defMod - DEF modifier
 * @param resMod - RES modifier
 * @param dmgMod - DMG% modifier
 * @param stunMod - Stun modifier (default 1.0)
 * @param dmgTaken - Damage taken multiplier (default 1.0)
 * @returns Final damage value
 */
export function calculateFinalDamage(
  baseDMG: number,
  critMod: number,
  defMod: number,
  resMod: number,
  dmgMod: number,
  stunMod: number = 1.0,
  dmgTaken: number = 1.0
): number {
  return baseDMG * dmgMod * critMod * resMod * defMod * stunMod * dmgTaken;
}

/**
 * Simplified damage estimation for optimizer scoring
 * Uses standardized enemy and typical skill multiplier
 *
 * @param stats - Character stats object
 * @param skillMultiplier - Skill motion value (default 2.5 = 250% ATK)
 * @param dmgBonuses - Array of damage% bonuses (e.g., [0.30, 0.15] for 30% + 15%)
 * @param defShred - DEF Shred from debuffs as decimal (0.25 = 25%)
 * @param resShred - RES Shred from debuffs as decimal (0.25 = 25%)
 * @param enemyDEF - Enemy DEF (defaults to STANDARD_ENEMY if not provided)
 * @param enemyRES - Enemy RES (defaults to STANDARD_ENEMY if not provided)
 * @returns Estimated damage per hit
 */
export function estimateDamage(
  stats: {
    ATK: number;
    critRate: number;
    critDMG: number;
    penRatio?: number;
    flatPEN?: number;
  },
  skillMultiplier: number = 2.5,
  dmgBonuses: number[] = [],
  defShred: number = 0,
  resShred: number = 0,
  enemyDEF: number = STANDARD_ENEMY.baseDEF,
  enemyRES: number = STANDARD_ENEMY.attributeRES
): number {
  // Base damage
  const baseDMG = calculateBaseDamage(skillMultiplier, stats.ATK);

  // CRIT modifier
  const critMod = calculateCRITModifier(stats.critRate, stats.critDMG);

  // DEF modifier - using ATK / (ATK + EffectiveDEF) formula
  const effectiveDEF = calculateEffectiveDEF(
    enemyDEF,
    defShred,
    stats.penRatio || 0,
    stats.flatPEN || 0
  );
  const defMod = calculateDEFModifier(stats.ATK, effectiveDEF);

  // RES modifier with RES shred applied
  const resMod = calculateRESModifier(
    enemyRES,
    0, // No all-type RES
    resShred, // RES reduction from debuffs
    0  // No RES PEN
  );

  // DMG% modifier
  const dmgMod = calculateDMGModifier(dmgBonuses);

  // Calculate final damage
  return calculateFinalDamage(baseDMG, critMod, defMod, resMod, dmgMod);
}

/**
 * Calculate status effect damage (Burn, Shock, etc.)
 *
 * @param statusType - Type of status effect
 * @param ATK - Character's ATK stat
 * @param dmgBonuses - Applicable damage% bonuses
 * @param resShred - RES Shred from debuffs as decimal (0.25 = 25%)
 * @param enemyRES - Enemy RES (defaults to STANDARD_ENEMY if not provided)
 * @returns Status effect damage per proc/tick
 */
export function calculateStatusDamage(
  statusType: keyof typeof STATUS_EFFECT_MULTIPLIERS,
  ATK: number,
  dmgBonuses: number[] = [],
  resShred: number = 0,
  enemyRES: number = STANDARD_ENEMY.attributeRES
): number {
  const baseDMG = ATK * STATUS_EFFECT_MULTIPLIERS[statusType];
  const dmgMod = calculateDMGModifier(dmgBonuses);

  // Status effects bypass DEF but are affected by RES
  const resMod = calculateRESModifier(
    enemyRES,
    0, // No all-type RES
    resShred,
    0
  );

  return baseDMG * dmgMod * resMod;
}

/**
 * Calculate Sheer Force damage for Rupture agents
 *
 * Formula: (ATK × 0.30) + (HP × 0.10)
 * Sheer Force completely ignores DEF - it's true damage.
 * This is why PEN stats are dead stats for Rupture agents.
 *
 * @param ATK - Character's total ATK stat
 * @param HP - Character's total HP stat
 * @param dmgBonuses - Applicable damage% bonuses
 * @param resShred - RES Shred as decimal (0.20 = 20%)
 * @returns Sheer Force damage
 */
export function calculateSheerForce(
  ATK: number,
  HP: number,
  dmgBonuses: number[] = [],
  resShred: number = 0
): number {
  // Base Sheer Force damage
  const baseDMG = (ATK * 0.30) + (HP * 0.10);

  // DMG% modifier
  const dmgMod = calculateDMGModifier(dmgBonuses);

  // RES modifier - Sheer Force IS affected by RES
  const resMod = calculateRESModifier(
    STANDARD_ENEMY.attributeRES,
    STANDARD_ENEMY.allTypeRES,
    resShred,
    0
  );

  // NO DEF modifier - Sheer Force bypasses DEF entirely
  return baseDMG * dmgMod * resMod;
}

/**
 * Default Laceration multiplier for Armorer agents.
 *
 * Sharp DMG does not benefit from CRIT DMG Bonus - it calculates Laceration DMG
 * Bonus instead. The value is static per agent (nothing in a build changes it),
 * and is stored per agent as lvl60Stats.lacerationDamage. This constant is only
 * the fallback for an Armorer missing that field.
 *
 * Both released Armorers (Claret and Sunbringer) sit at 150%, confirmed
 * post-release. The real value still lives in the agent data rather than here,
 * so an Armorer that breaks the pattern needs no code change.
 */
export const LACERATION_MULTIPLIER = 1.50;

/**
 * CRIT Rate (as a percentage) at which an Armorer's Laceration modifier
 * flattens completely.
 *
 * The first CRIT check caps at 100% and the excess rolls a second check that
 * also caps at 100%, so both are saturated at 200% and further CRIT Rate adds
 * nothing. Unlike the 100% cap other specialties hit, this one is reachable on
 * a real build, so feedback should warn above it.
 */
export const ARMORER_CRIT_RATE_CAP = 200;

/**
 * Calculate the average Laceration modifier for Armorer agents.
 *
 * Armorer replaces the usual CRIT calculation:
 *  - Sharp DMG ignores CRIT DMG Bonus entirely, using a fixed Laceration
 *    multiplier instead.
 *  - CRIT Rate above 100% is not wasted: the excess rolls a second, independent
 *    Laceration check ("CRIT twice"), so overcapping CRIT Rate keeps scaling.
 *
 * Formula: 1 + (min(CR, 1) x LACERATION) + (max(CR - 1, 0) x LACERATION)
 * which simplifies to 1 + (CR x LACERATION) for CR up to 200%.
 *
 * Note this means CRIT DMG contributes nothing here. For Claret it is still
 * valuable, but only via her core passive converting initial CRIT DMG into
 * CRIT Rate - that conversion happens upstream in stat-calculator.service.ts.
 *
 * @param critRate - CRIT Rate as decimal (1.20 = 120%)
 * @param lacerationBonus - Additional Laceration DMG Bonus as decimal (0.20 = 20%)
 * @returns Average Laceration multiplier
 */
export function calculateLacerationModifier(
  critRate: number,
  lacerationBonus: number = 0,
  lacerationBase: number = LACERATION_MULTIPLIER
): number {
  const multiplier = lacerationBase + lacerationBonus;

  // First CRIT check, capped at 100%
  const firstCheck = Math.min(Math.max(critRate, 0), 1.0);

  // Excess CRIT Rate rolls a second Laceration check, also capped at 100%
  const secondCheck = Math.min(Math.max(critRate - 1.0, 0), 1.0);

  return 1 + (firstCheck * multiplier) + (secondCheck * multiplier);
}

/**
 * Calculate Sharp DMG for Armorer agents.
 *
 * All DMG dealt by an Armorer's skills is Sharp DMG, which uses DEF as the
 * DMG Multiplier instead of ATK. ATK is a dead stat for these agents.
 *
 * Because DEF replaces ATK as the scaling stat, it is also DEF that competes
 * with the enemy's DEF in the defense modifier.
 *
 * @param DEF - Character's total DEF stat (the scaling stat)
 * @param skillMultiplier - Skill motion value (e.g. 2.5 for 250% DEF)
 * @param critRate - CRIT Rate as decimal (1.20 = 120%)
 * @param dmgBonuses - Applicable damage% bonuses
 * @param defShred - DEF Shred from debuffs as decimal
 * @param penRatio - PEN Ratio as decimal
 * @param flatPEN - Flat PEN value
 * @param lacerationBonus - Additional Laceration DMG Bonus as decimal
 * @param enemyDEF - Enemy DEF
 * @param enemyRES - Enemy RES
 * @param resShred - RES Shred as decimal
 * @param lacerationBase - Agent's Laceration DMG as decimal (1.50 = 150%); static
 *                         per agent, taken from lvl60Stats.lacerationDamage
 * @returns Estimated Sharp DMG per hit
 */
export function calculateSharpDamage(
  DEF: number,
  skillMultiplier: number = 2.5,
  critRate: number = 0,
  dmgBonuses: number[] = [],
  defShred: number = 0,
  penRatio: number = 0,
  flatPEN: number = 0,
  lacerationBonus: number = 0,
  enemyDEF: number = STANDARD_ENEMY.baseDEF,
  enemyRES: number = STANDARD_ENEMY.attributeRES,
  resShred: number = 0,
  lacerationBase: number = LACERATION_MULTIPLIER
): number {
  // Base damage scales off DEF rather than ATK
  const baseDMG = calculateBaseDamage(skillMultiplier, DEF);

  // Laceration replaces the standard CRIT modifier
  const critMod = calculateLacerationModifier(critRate, lacerationBonus, lacerationBase);

  // DEF modifier - the character's DEF is what competes with enemy DEF here
  const effectiveDEF = calculateEffectiveDEF(enemyDEF, defShred, penRatio, flatPEN);
  const defMod = calculateDEFModifier(DEF, effectiveDEF);

  const resMod = calculateRESModifier(enemyRES, STANDARD_ENEMY.allTypeRES, resShred, 0);
  const dmgMod = calculateDMGModifier(dmgBonuses);

  return calculateFinalDamage(baseDMG, critMod, defMod, resMod, dmgMod);
}

/**
 * Calculate Anomaly Buildup rate
 *
 * Formula: BaseAnomaly × (1 + AP%)
 * AP = Anomaly Proficiency
 *
 * @param baseAnomaly - Base anomaly buildup from skill
 * @param anomalyProficiency - Anomaly Proficiency as decimal (1.50 = 150%)
 * @returns Effective anomaly buildup
 */
export function calculateAnomalyBuildup(
  baseAnomaly: number,
  anomalyProficiency: number
): number {
  return baseAnomaly * (1 + anomalyProficiency);
}

/**
 * Calculate Daze (stun progress) contribution
 *
 * Formula: DazeApplied / EnemyDazeGauge
 * Higher Impact increases Daze applied.
 *
 * @param baseDaze - Base daze from skill
 * @param impact - Character's Impact stat
 * @param enemyDazeGauge - Enemy's daze gauge multiplier (1.0 = baseline boss)
 * @returns Stun progress percentage (0.0 - 1.0+)
 */
export function calculateDazeContribution(
  baseDaze: number,
  impact: number,
  enemyDazeGauge: number = 1.0
): number {
  // Impact scales the daze applied
  const dazeApplied = baseDaze * (1 + impact / 1000);
  return dazeApplied / enemyDazeGauge;
}
