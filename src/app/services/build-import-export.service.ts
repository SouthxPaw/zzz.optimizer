import { Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { BuildService, AgentBuild } from './build.service';
import { DiscService } from './disc.service';
import { DiscLoadoutService } from './disc-loadout.service';
import { Disc } from '../models/disc.model';
import { DiscLoadout } from '../models/disc-loadout.model';

export interface ExportData {
  version: string;
  exportDate: string;
  builds: AgentBuild[];
  discs: Disc[];
  loadouts?: DiscLoadout[]; // Optional for backwards compatibility
  checksum?: string; // From 3.1 on; absent in older exports
}

/** The user's data as it was just before a replace import cleared it. */
interface ImportSnapshot {
  builds: AgentBuild[];
  discs: Disc[];
  loadouts: DiscLoadout[];
  /** Clearing builds also clears the selection, so it is put back too */
  selectedBuildId: string | null;
}

@Injectable({
  providedIn: 'root'
})
export class BuildImportExportService {
  private readonly EXPORT_VERSION = '3.1';

  // Version history:
  // 1.0 - Initial version (basic builds and discs)
  // 2.0 - Added W-Engine refinement properties, mindscape effects, icons
  // 3.0 - Added disc loadouts support
  // 3.1 - Loadouts shared across agents; export carries a checksum so an
  //       edited or damaged file is refused on import

  constructor(
    private buildService: BuildService,
    private discService: DiscService,
    private discLoadoutService: DiscLoadoutService
  ) { }

  /**
   * Export all builds, discs, and loadouts to JSON
   */
  async exportBuilds(): Promise<string> {
    const builds = await this.buildService.getAllBuilds();
    const discs = await this.discService.getAllDiscs();
    const loadouts = this.discLoadoutService.getAllLoadouts();

    const exportData: ExportData = {
      version: this.EXPORT_VERSION,
      exportDate: new Date().toISOString(),
      builds: builds,
      discs: discs,
      loadouts: loadouts
    };

    // checksum goes last, so stripping it on import leaves the same key order
    exportData.checksum = this.computeChecksum(exportData);

    return JSON.stringify(exportData, null, 2);
  }

  /**
   * Download builds as a JSON file
   */
  async downloadBuilds(): Promise<void> {
    const json = await this.exportBuilds();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);

    const link = document.createElement('a');
    link.href = url;
    const timestamp = new Date().toISOString().replace(/:/g, '-').replace(/\..+/, '');
    link.download = `zzz-optimizer-builds-${timestamp}.json`;
    link.click();

    URL.revokeObjectURL(url);
  }

  /**
   * Import builds from JSON data
   */
  async importBuilds(jsonData: string, replaceExisting: boolean = false): Promise<{ success: boolean; message: string; buildsImported: number; discsImported: number; loadoutsImported: number }> {
    // Set once a replace import has taken its copy and started deleting
    let snapshot: ImportSnapshot | null = null;

    try {
      const data: ExportData = JSON.parse(jsonData);

      // Files from 3.1 on carry a checksum: refuse one that was edited or damaged
      const integrity = this.checkIntegrity(data);
      if (!integrity.valid) {
        return {
          success: false,
          message: `Invalid import file: ${integrity.message}`,
          buildsImported: 0,
          discsImported: 0,
          loadoutsImported: 0
        };
      }

      // Validate data structure
      const validation = this.validateImportData(data);
      if (!validation.valid) {
        return {
          success: false,
          message: `Invalid import file: ${validation.message}`,
          buildsImported: 0,
          discsImported: 0,
          loadoutsImported: 0
        };
      }

      // Check version compatibility
      const fileVersion = data.version || '1.0';  // Default to 1.0 for old files
      const compatibilityCheck = this.checkVersionCompatibility(fileVersion);

      if (!compatibilityCheck.compatible) {
        return {
          success: false,
          message: compatibilityCheck.message,
          buildsImported: 0,
          discsImported: 0,
          loadoutsImported: 0
        };
      }

      // Migrate data if from older version
      const migratedData = this.migrateData(data, fileVersion);

      // If replacing, keep a copy of the current data first, so a save that
      // fails partway through can be undone instead of leaving the user with
      // their old data deleted and the new data only half written.
      if (replaceExisting) {
        snapshot = await this.takeSnapshot();
        await this.buildService.clearAllBuilds();
        await this.discService.clearAllDiscs();
        this.discLoadoutService.clearAllLoadouts();
      }

      // Import discs first (builds and loadouts reference them), in one
      // all-or-nothing batch. A disc you already have is overwritten with the
      // file's version, the same way builds and loadouts with a matching id are.
      let discsImported = 0;
      let discsFailed = 0;
      try {
        await this.discService.importDiscs(migratedData.discs);
        discsImported = migratedData.discs.length;
      } catch (error) {
        discsFailed = migratedData.discs.length;
        console.warn('Failed to import discs:', error);
      }

      // Import builds
      let buildsImported = 0;
      let buildsFailed = 0;
      for (const build of migratedData.builds) {
        try {
          await this.buildService.importBuild(build);
          buildsImported++;
        } catch (error) {
          buildsFailed++;
          console.warn('Failed to import build:', build, error);
        }
      }

      // Import loadouts (if present in the export file)
      let loadoutsImported = 0;
      let loadoutsSkipped = 0;
      let loadoutsFailed = false;
      if (migratedData.loadouts && migratedData.loadouts.length > 0) {
        const result = this.discLoadoutService.importLoadoutList(migratedData.loadouts);
        loadoutsImported = result.imported;
        loadoutsSkipped = result.skipped;
        loadoutsFailed = !result.saved;
      }

      if (discsFailed > 0 || buildsFailed > 0 || loadoutsFailed) {
        const failed = this.describeFailures(discsFailed, buildsFailed, loadoutsFailed);

        if (snapshot) {
          const restored = await this.restoreSnapshot(snapshot);
          return {
            success: false,
            message: restored
              ? `Import failed: ${failed} could not be saved, so nothing was changed and your previous data was restored. ` +
                'Your browser storage may be full.'
              : `Import failed: ${failed} could not be saved, and your previous data could not be fully restored. ` +
                'Import your most recent backup file to get it back. Your browser storage may be full.',
            buildsImported: 0,
            discsImported: 0,
            loadoutsImported: 0
          };
        }

        // Merging deletes nothing, so the existing data is intact; say what is missing.
        return {
          success: false,
          message: `Import only partly finished: ${failed} could not be saved. ` +
            'Your existing data was kept. Your browser storage may be full.',
          buildsImported,
          discsImported,
          loadoutsImported
        };
      }

      // Recalculate every imported build against current reference data.
      // Imported builds carry the score they were exported with, which goes stale
      // if agent stats or stat weights changed since the export was taken.
      // Runs after discs are imported so disc lookups resolve.
      if (buildsImported > 0) {
        try {
          await this.buildService.recalculateAllBuilds();
        } catch (error) {
          // A failed recalculation should not fail the import - the builds are
          // already saved, they just keep their exported scores until next edit.
          console.warn('Failed to recalculate builds after import:', error);
        }
      }

      const versionWarning = fileVersion !== this.EXPORT_VERSION
        ? ` (migrated from version ${fileVersion})`
        : '';

      const loadoutMessage = loadoutsImported > 0 ? `, ${loadoutsImported} loadouts` : '';
      const skippedMessage = loadoutsSkipped > 0
        ? `. ${loadoutsSkipped} loadout(s) skipped: the ${this.discLoadoutService.MAX_LOADOUTS}-loadout limit was reached`
        : '';

      return {
        success: true,
        message: `Successfully imported ${buildsImported} builds, ${discsImported} discs${loadoutMessage}${versionWarning}${skippedMessage}`,
        buildsImported,
        discsImported,
        loadoutsImported
      };
    } catch (error) {
      const restored = snapshot ? await this.restoreSnapshot(snapshot) : true;
      const reason = error instanceof Error ? error.message : 'Unknown error';
      return {
        success: false,
        message: restored
          ? `Import failed: ${reason}`
          : `Import failed: ${reason}. Your previous data could not be fully restored; import your most recent backup file to get it back.`,
        buildsImported: 0,
        discsImported: 0,
        loadoutsImported: 0
      };
    }
  }

  /** Copy of the current data, taken before a replace import deletes it. */
  private async takeSnapshot(): Promise<ImportSnapshot> {
    const selected = await firstValueFrom(this.buildService.selectedBuild$);
    return {
      builds: [...await this.buildService.getAllBuilds()],
      discs: [...await this.discService.getAllDiscs()],
      loadouts: [...this.discLoadoutService.getAllLoadouts()],
      selectedBuildId: selected?.id ?? null
    };
  }

  /**
   * Undo a failed replace import: clear whatever got written, then put the
   * snapshot back. Returns false if any part of it could not be saved.
   */
  private async restoreSnapshot(snapshot: ImportSnapshot): Promise<boolean> {
    let ok = true;
    try {
      await this.buildService.clearAllBuilds();
      await this.discService.clearAllDiscs();
    } catch (error) {
      console.error('Restore: could not clear partial import:', error);
      ok = false;
    }

    try {
      await this.discService.importDiscs(snapshot.discs);
    } catch (error) {
      console.error('Restore: could not put back discs:', error);
      ok = false;
    }

    for (const build of snapshot.builds) {
      try {
        await this.buildService.importBuild(build);
      } catch (error) {
        console.error('Restore: could not put back build:', build, error);
        ok = false;
      }
    }

    if (!this.discLoadoutService.restoreLoadouts(snapshot.loadouts)) {
      ok = false;
    }

    if (snapshot.selectedBuildId) {
      const builds = await this.buildService.getAllBuilds();
      const selected = builds.find(b => b.id === snapshot.selectedBuildId);
      if (selected) {
        this.buildService.selectBuild(selected);
      }
    }

    return ok;
  }

  /** "3 discs, 1 build and the loadouts" */
  private describeFailures(discs: number, builds: number, loadouts: boolean): string {
    const parts: string[] = [];
    if (discs > 0) parts.push(`${discs} disc${discs === 1 ? '' : 's'}`);
    if (builds > 0) parts.push(`${builds} build${builds === 1 ? '' : 's'}`);
    if (loadouts) parts.push('the loadouts');
    return parts.length > 1
      ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
      : parts[0];
  }

  /**
   * Check if the import file version is compatible with the current app version
   */
  private checkVersionCompatibility(fileVersion: string): { compatible: boolean; message: string } {
    const supportedVersions = ['1.0', '2.0', '3.0', '3.1'];  // List of versions we can import

    // Parse version numbers for comparison
    const parseVersion = (version: string): number => {
      const [major, minor] = version.split('.').map(Number);
      return major * 100 + (minor || 0);
    };

    const fileVersionNum = parseVersion(fileVersion);
    const currentVersionNum = parseVersion(this.EXPORT_VERSION);

    // Check if version is supported
    if (!supportedVersions.includes(fileVersion)) {
      // Check if file is from a future version
      if (fileVersionNum > currentVersionNum) {
        return {
          compatible: false,
          message: `Import file is from a newer version (${fileVersion}). Please update ZZZ Optimizer to import this file.`
        };
      }

      // Unknown/unsupported version
      return {
        compatible: false,
        message: `Unsupported import file version (${fileVersion}). Supported versions: ${supportedVersions.join(', ')}`
      };
    }

    // File version is supported
    if (fileVersionNum < currentVersionNum) {
      // Older version - will be migrated
      return {
        compatible: true,
        message: `Import file will be migrated from version ${fileVersion} to ${this.EXPORT_VERSION}`
      };
    }

    // Same version
    return {
      compatible: true,
      message: 'Import file version matches current version'
    };
  }

  /**
   * Check the file's checksum. Exports from before 3.1 have none and are
   * accepted so existing backups still import; from 3.1 on it is required.
   * This catches hand edits and damaged files. It is not tamper-proof: the
   * app's code is public, so a determined person could recompute it.
   */
  private checkIntegrity(data: ExportData): { valid: boolean; message: string } {
    if (!data || typeof data !== 'object') {
      return { valid: false, message: 'File is not an export' };
    }

    const [major, minor] = String(data.version || '1.0').split('.').map(Number);
    const needsChecksum = major > 3 || (major === 3 && (minor || 0) >= 1);
    if (!needsChecksum) {
      return { valid: true, message: 'Older export, no checksum' };
    }

    const { checksum, ...payload } = data;
    if (typeof checksum !== 'string' || checksum !== this.computeChecksum(payload)) {
      return {
        valid: false,
        message: 'The file was changed after it was exported or is damaged. Export it again from ZZZ Optimizer.'
      };
    }
    return { valid: true, message: 'Checksum matches' };
  }

  /**
   * 53-bit hash (cyrb53) of the export without its checksum. Synchronous and
   * works without a secure context, unlike crypto.subtle.
   */
  private computeChecksum(payload: Omit<ExportData, 'checksum'>): string {
    const text = JSON.stringify(payload);
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < text.length; i++) {
      const ch = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
  }

  /**
   * Validate import data structure
   */
  private validateImportData(data: ExportData): { valid: boolean; message: string } {
    // Check for required fields
    if (!data.builds) {
      return { valid: false, message: 'Missing builds data' };
    }

    if (!data.discs) {
      return { valid: false, message: 'Missing discs data' };
    }

    if (!Array.isArray(data.builds)) {
      return { valid: false, message: 'Builds data must be an array' };
    }

    if (!Array.isArray(data.discs)) {
      return { valid: false, message: 'Discs data must be an array' };
    }

    // Validate loadouts if present (optional for backwards compatibility)
    if (data.loadouts !== undefined && !Array.isArray(data.loadouts)) {
      return { valid: false, message: 'Loadouts data must be an array' };
    }

    // Validate each build has required fields
    for (let i = 0; i < data.builds.length; i++) {
      const build = data.builds[i];
      if (!build.id) {
        return { valid: false, message: `Build at index ${i} missing required field: id` };
      }
      if (!build.agentId) {
        return { valid: false, message: `Build at index ${i} missing required field: agentId` };
      }
      if (build.equippedDiscs === undefined) {
        return { valid: false, message: `Build at index ${i} missing required field: equippedDiscs` };
      }
    }

    // Validate each disc has required fields
    for (let i = 0; i < data.discs.length; i++) {
      const disc = data.discs[i];
      if (!disc.uid) {
        return { valid: false, message: `Disc at index ${i} missing required field: uid` };
      }
      if (!disc.slot) {
        return { valid: false, message: `Disc at index ${i} missing required field: slot` };
      }
      if (!disc.set) {
        return { valid: false, message: `Disc at index ${i} missing required field: set` };
      }
    }

    // Validate each loadout has required fields (if present)
    if (data.loadouts) {
      for (let i = 0; i < data.loadouts.length; i++) {
        const loadout = data.loadouts[i];
        if (!loadout || typeof loadout !== 'object') {
          return { valid: false, message: `Loadout at index ${i} is not a loadout` };
        }
        if (!loadout.id || typeof loadout.id !== 'string') {
          return { valid: false, message: `Loadout at index ${i} missing required field: id` };
        }
        if (typeof loadout.name !== 'string' || loadout.name.trim().length === 0) {
          return { valid: false, message: `Loadout at index ${i} missing required field: name` };
        }
        if (!loadout.equippedDiscs || typeof loadout.equippedDiscs !== 'object' || Array.isArray(loadout.equippedDiscs)) {
          return { valid: false, message: `Loadout at index ${i} missing required field: equippedDiscs` };
        }
        // Each slot must hold a disc; the modal reads uid and set from every one
        for (const disc of Object.values(loadout.equippedDiscs) as any[]) {
          if (!disc || typeof disc !== 'object' || !disc.uid || !disc.set) {
            return { valid: false, message: `Loadout at index ${i} has an invalid disc` };
          }
        }
      }
    }

    return { valid: true, message: 'Import data is valid' };
  }

  /**
   * Migrate data from older versions to current format
   */
  private migrateData(data: ExportData, fromVersion: string): ExportData {
    let migratedData = { ...data };

    // Migrate from version 1.0 to 2.0
    if (fromVersion === '1.0') {
      // Ensure all builds have wEngineRefinement field (default to 1)
      migratedData.builds = migratedData.builds.map(build => {
        if (build.wEngineRefinement === undefined) {
          build.wEngineRefinement = 1;
        }
        return build;
      });

      // Ensure W-Engines have the new properties structure
      migratedData.builds = migratedData.builds.map(build => {
        if (build.equippedWEngine && !build.equippedWEngine.effect.properties) {
          // Old W-Engine format - properties will be added when reference data is loaded
        }
        return build;
      });
    }

    // Migrate from version 2.0 to 3.0
    if (fromVersion === '2.0' || fromVersion === '1.0') {
      // Version 3.0 adds loadouts support
      // Initialize loadouts array if not present (will be empty for old exports)
      if (!migratedData.loadouts) {
        migratedData.loadouts = [];
      }

      // Ensure all builds have the new optional fields with defaults
      migratedData.builds = migratedData.builds.map(build => {
        // enabledDiscs defaults to all enabled (true for all slots)
        if (build.enabledDiscs === undefined) {
          build.enabledDiscs = {};
        }
        // activeUpgradePlanId is optional, no default needed
        return build;
      });
    }

    // Update version to current
    migratedData.version = this.EXPORT_VERSION;

    return migratedData;
  }

  /**
   * Read file from input element
   */
  async readFileAsText(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        if (e.target?.result) {
          resolve(e.target.result as string);
        } else {
          reject(new Error('Failed to read file'));
        }
      };
      reader.onerror = () => reject(new Error('File reading error'));
      reader.readAsText(file);
    });
  }
}
