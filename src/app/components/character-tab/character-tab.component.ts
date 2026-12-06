import {
  Component,
  OnInit,
  OnDestroy,
  HostListener,
  ViewChild,
  ElementRef,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Injector,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ScrollingModule } from '@angular/cdk/scrolling';
import { DragDropModule, CdkDragDrop, moveItemInArray } from '@angular/cdk/drag-drop';
import { Subject, takeUntil, debounceTime, distinctUntilChanged, firstValueFrom } from 'rxjs';
import { HttpClient } from '@angular/common/http';
import { Agent, DiscSlot } from '../../models/agent.model';
import { WEngine } from '../../models/wengine.model';
import { Disc, MainStatType, SubStatType } from '../../models/disc.model';
import { DiscLoadout } from '../../models/disc-loadout.model';
import { AgentService } from '../../services/agent.service';
import { WEngineService } from '../../services/wengine.service';
import { DiscService } from '../../services/disc.service';
import { DbService } from '../../services/db.service';
import { DiscSetService, DiscSet } from '../../services/disc-set.service';
import { BuildService, AgentBuild } from '../../services/build.service';
import { DiscLoadoutService } from '../../services/disc-loadout.service';
import { StatCalculatorService } from '../../services/stat-calculator.service';
import { ScoringService } from '../../services/scoring.service';
import { ImagePreloaderService } from '../../services/image-preloader.service';
import { DataMappingService } from '../../services/data-mapping.service';
import { versionedUrl } from '../../utils/versioned-url';
import {
  DiscRating,
  BuildRating,
  FeedbackItem,
} from '../../constants/disc-scoring';
import {
  DISC_MAIN_STAT_MAX,
  MAIN_STAT_BY_SLOT,
} from '../../constants/main-stat-possibilities';
import { OptimizerComponent } from '../optimizer/optimizer.component';
// Type-only (see the CanvasShareImageService note above): the Enka import
// stack is only reachable from the import modal, so the implementations are
// fetched on demand in loadEnkaServices().
import type { EnkaApiService, EnkaImportResult } from '../../services/enka-api.service';
import type { EnkaImportService, ImportComparison } from '../../services/enka-import.service';
import { UpgradePlanService } from '../../services/upgrade-plan.service';
import { LoadingService } from '../../services/loading.service';
import { NotificationService } from '../../services/notification.service';
import { UpgradePlan } from '../../models/upgrade-plan.model';
import { calculateRollCount } from '../../constants/substat-rolls';
import { UpgradePlansComponent } from '../upgrade-plans/upgrade-plans.component';
import { DiscSetPickerComponent } from '../disc-set-picker/disc-set-picker.component';
// Type-only: `import type` is erased at compile time, so referencing
// ShareImageData here does not pull the 1,700-line canvas service into the
// eagerly loaded bundle. The implementation is fetched on demand in
// loadCanvasShareService().
import type {
  CanvasShareImageService,
  ShareImageData,
} from '../../services/canvas-share-image.service';
import { getDiscValidationErrors, hasValidationErrors } from '../../utils/disc-validation';
import { fadeIn, scaleIn, fadeInUp, expandCollapse, fadeInFast, slideInRight } from '../../animations/route-animations';

interface MindscapeData {
  mindscapes: {
    [agentId: string]: {
      [level: string]: Array<{
        type: string;
        value: number;
        format: string;
        note?: string;
        name?: string;
      }>;
    };
  };
}

@Component({
  selector: 'app-character-tab',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    ScrollingModule,
    DragDropModule,
    OptimizerComponent,
    UpgradePlansComponent,
    DiscSetPickerComponent,
  ],
  templateUrl: './character-tab.component.html',
  styleUrls: ['./character-tab.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  animations: [fadeIn, scaleIn, fadeInUp, expandCollapse, fadeInFast, slideInRight],
})
export class CharacterTabComponent implements OnInit, OnDestroy {
  // Expose Object for template use
  Object = Object;

  // User builds (not reference data!)
  builds: AgentBuild[] = [];
  selectedBuild: AgentBuild | null = null;

  // Active tab
  activeTab: 'builds' | 'upgrade-plans' | 'optimizer' = 'builds';

  // Available upgrade plans (stored locally for change detection)
  availablePlans: UpgradePlan[] = [];

  // Reference data for adding new builds
  referenceAgents: Agent[] = [];
  /**
   * referenceAgents indexed by id.
   *
   * Agent lookups happen from template bindings - icon, element, rarity and
   * specialty are each read per build, per change detection pass. A linear
   * find() over ~60 agents for every one of those turns a trivial property
   * read into thousands of comparisons per frame, which is a large part of
   * why interaction feels sluggish on the builds list.
   */
  private referenceAgentsById = new Map<string, Agent>();
  referenceWEngines: WEngine[] = [];
  referenceDiscSets: DiscSet[] = [];

  // UI state
  showAddAgentModal = false;
  selectedAgentForAdd: Agent | null = null;
  showDiscPicker = false;
  selectedDiscSlot: DiscSlot | null = null;
  showShareModal = false;
  showCompareModal = false;
  compareDiscSlot: DiscSlot | null = null;
  compareCustomDisc: Partial<Disc> | null = null;

  // Disc Loadout modal state
  showLoadoutsModal = false;
  agentLoadouts: DiscLoadout[] = [];

  // Mobile responsiveness
  @ViewChild('buildHeader', { read: ElementRef }) buildHeader?: ElementRef;
  @ViewChild('buildsGrid', { read: ElementRef }) buildsGrid?: ElementRef;
  isMobile: boolean = false;
  showScrollTopButton: boolean = false;
  selectedLoadoutForPreview: DiscLoadout | null = null;
  loadoutPreviewStats: any = null; // Will hold calculated stats for preview
  loadoutValidation: { isValid: boolean; missingSlots: string[]; availableSlots: string[] } | null = null;
  newLoadoutName = '';

  // Create/Save loadout flow state
  showSaveCurrentForm = false;
  showCreateEmptyForm = false;
  newLoadoutDiscs: { [slot: string]: Disc } = {};
  loadoutCreationSlot: DiscSlot | null = null; // Track which slot we're selecting for

  @ViewChild('shareCanvas') shareCanvasRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('shareCard') shareCardRef!: ElementRef<HTMLDivElement>;

  // Bonus enable/disable toggles (for stat calculations)
  includeWEngineBonuses = true;
  includeMindscapeBonuses = true;
  includePassiveBonuses = true;
  includeSetBonuses = true;

  // In-game stats mode (matches in-game character screen)
  // When enabled: only base stats + W-Engine base ATK & substat + disc stats + 2pc bonuses
  inGameStatsMode = false;

  // Track failed video loads to prevent infinite error loops
  private failedVideoLoads = new Set<string>();

  // Disc creation state
  showDiscForm = false;
  selectedDiscSetForCreation: DiscSet | null = null;
  editingDiscUid: string | null = null; // Track which disc is being edited
  isEditMode: boolean = false; // Track if we're editing vs creating
  discFormData = {
    mainStatType: '', // Only used for slots 4-6
    mainStatValue: '' as string | number, // Can be string for input, number for processing
    subStats: [] as Array<{ type: string; value: string | number }>,
  };

  // Disc slots
  discSlots: DiscSlot[] = [
    'Drive1',
    'Drive2',
    'Drive3',
    'Drive4',
    'Drive5',
    'Drive6',
  ];

  // Available substat types (for dropdown options)
  availableSubStatTypes: Array<{ value: SubStatType; label: string }> = [
    { value: 'HP', label: 'HP' },
    { value: 'HP%', label: 'HP%' },
    { value: 'ATK', label: 'ATK' },
    { value: 'ATK%', label: 'ATK%' },
    { value: 'DEF', label: 'DEF' },
    { value: 'DEF%', label: 'DEF%' },
    { value: 'CRIT_Rate', label: 'CRIT Rate' },
    { value: 'CRIT_DMG', label: 'CRIT DMG' },
    { value: 'Anomaly_Proficiency', label: 'Anomaly Proficiency' },
    { value: 'PEN', label: 'PEN (Flat)' },
  ];

  // Disc inventory (user's created discs)
  allDiscs: Disc[] = [];

  // Disc picker filters
  discSearchTerm = '';
  discEffectSearchTerm = '';
  discFilterSet = '';
  showOnlyUnequipped = false;

  // Search subjects for debouncing
  private discSearchSubject$ = new Subject<string>();
  private discEffectSearchSubject$ = new Subject<string>();
  private wengineSearchSubject$ = new Subject<string>();

  // Actual debounced search values
  private debouncedDiscSearch = '';
  private debouncedDiscEffectSearch = '';
  private debouncedWEngineSearch = '';

  // Cached filtered results to avoid re-filtering on every change detection
  cachedFilteredDiscSets: DiscSet[] = [];
  cachedFilteredDiscs: Disc[] = [];

  // OPTIMIZATION: Memoization caches for score calculations
  private discScoreCache = new Map<string, { score: number; rating: DiscRating }>();
  private buildScoreCache = new Map<string, { score: number; rating: BuildRating }>();
  private loadoutSetCountCache = new Map<string, string>();

  // OPTIMIZATION: Cached results for expensive template functions
  private cachedSubstatBreakdown: ReturnType<typeof this.computeSubstatBreakdown> | null = null;
  private cachedMindscapeBonuses: ReturnType<typeof this.computeMindscapeBonuses> | null = null;
  private cachedPassiveBonuses: ReturnType<typeof this.computePassiveBonuses> | null = null;
  private cachedWEngineRefinementBonuses: ReturnType<typeof this.computeWEngineRefinementBonuses> | null = null;
  private cachedFilteredAgents: Agent[] | null = null;
  private cachedFilteredWEngines: WEngine[] | null = null;
  private lastAgentFilterKey = '';
  private lastWEngineFilterKey = '';
  private lastBuildStateKey = '';

  // W-Engine picker
  showWEnginePicker = false;
  wengineSearchTerm = '';
  wengineSpecialtyFilter = '';
  wengineRarityFilter = '';
  wengineSortBy = 'name';

  // Agent picker filters (multi-select for desktop)
  agentElementFilters: Set<string> = new Set();
  agentSpecialtyFilters: Set<string> = new Set();
  agentRarityFilter = '';
  agentSortBy = 'name';
  agentSearchTerm = ''; // Search by agent name

  // Legacy single-select filters (for mobile dropdowns)
  agentElementFilter = '';
  agentSpecialtyFilter = '';

  // Assumptions notice
  showAssumptionsNotice = !localStorage.getItem('assumptionsAcknowledged');

  // Confirmation dialog
  showConfirmDialog = false;
  confirmDialogData: {
    title: string;
    message: string;
    confirmText: string;
    cancelText: string;
    onConfirm: () => void;
    onCancel?: () => void;
  } = {
    title: '',
    message: '',
    confirmText: 'Confirm',
    cancelText: 'Cancel',
    onConfirm: () => {},
  };

  // Info dialog: acknowledgement-only messages that are too long for a toast.
  showInfoDialog = false;
  infoDialogData: { title: string; message: string; dismissText: string } = {
    title: '',
    message: '',
    dismissText: 'OK',
  };

  // Enka UID Import
  showEnkaImportModal = false;
  enkaUid = '';
  isImportingFromEnka = false;
  enkaImportError = '';
  enkaImportSuccess = '';
  uidHistory: Array<{ uid: string; username: string }> = [];
  showUidHistoryDropdown = false;
  private readonly UID_HISTORY_KEY = 'zzz_uid_history';
  private readonly MAX_UID_HISTORY = 10;
  /**
   * UID whose data the saved builds came from.
   *
   * Imports overwrite any build whose agent matches, so importing a friend's
   * profile silently replaces your own mindscapes, W-Engines and discs with
   * theirs. Remembering the owning UID lets the import warn before doing that,
   * instead of the damage only becoming visible later as wrong numbers.
   */
  private readonly OWNING_UID_KEY = 'zzz_owning_uid';

  private destroy$ = new Subject<void>();
  private previouslyFocusedElement: HTMLElement | null = null;
  private artistCreditChange$ = new Subject<void>();

  // Deferred DOM callbacks (scroll-into-view, focus). Tracked so they can be
  // cancelled on destroy - they capture element refs and would otherwise run
  // against a torn-down view if the user navigates away first.
  private pendingDomTimeouts = new Set<ReturnType<typeof setTimeout>>();

  // Click guard flags to prevent double-clicking
  private isProcessingDiscAction = false;
  private isProcessingWEngineAction = false;
  private isProcessingAgentAction = false;

  // Error field highlighting
  errorFields: Set<string> = new Set();

  // Mindscape data from mindscape-stats.json
  private mindscapeData: MindscapeData | null = null;

  constructor(
    private buildService: BuildService,
    private agentService: AgentService,
    private wEngineService: WEngineService,
    private discService: DiscService,
    private discSetService: DiscSetService,
    private discLoadoutService: DiscLoadoutService,
    private statCalculator: StatCalculatorService,
    private scoringService: ScoringService,
    private imagePreloader: ImagePreloaderService,
    private dataMappingService: DataMappingService,
    private upgradePlanService: UpgradePlanService,
    private loadingService: LoadingService,
    private notificationService: NotificationService,
    private cdr: ChangeDetectorRef,
    private http: HttpClient,
    private dbService: DbService,
    private injector: Injector,
  ) {
    // Load mindscape data
    this.loadMindscapeData();
  }

  ngOnInit() {
    // Load UID history from local storage
    this.loadUidHistory();

    // Load customizations from local storage
    this.loadCustomizations();

    // Initialize mobile detection
    this.checkIfMobile();

    // Subscribe to user builds
    this.buildService.builds$
      .pipe(takeUntil(this.destroy$))
      .subscribe((builds) => {
        this.builds = builds;
        // Auto-select first build if none selected
        if (builds.length > 0 && !this.selectedBuild) {
          this.selectBuild(builds[0]);
        }
        this.cdr.markForCheck();
      });

    // Subscribe to selected build
    this.buildService.selectedBuild$
      .pipe(takeUntil(this.destroy$))
      .subscribe(async (build) => {
        // Check if this build needs to be fixed BEFORE assigning it
        if (build) {
          // On page refresh, inGameStatsMode is always false (not persisted)
          // If build has In-Game Stats settings but toggle is off, restore full stats
          const has4pcDisabled = build.include4pcBonuses === false;
          if (has4pcDisabled && !this.inGameStatsMode) {
            // Build has In-Game Stats mode settings but toggle is off - restore full stats
            // Update the build first, which will recalculate stats and re-emit through observable
            await this.buildService.updateBuild(build.id, {
              includeWEngineBonuses: true,
              includeMindscapeBonuses: true,
              includePassiveBonuses: true,
              includeSetBonuses: true,
              include4pcBonuses: true
            });
            // Don't process this build further - wait for the updated build to come through
            return;
          }

          // Load toggle flags normally
          this.includeWEngineBonuses = build.includeWEngineBonuses ?? true;
          this.includeMindscapeBonuses = build.includeMindscapeBonuses ?? true;
          this.includePassiveBonuses = build.includePassiveBonuses ?? true;
          this.includeSetBonuses = build.includeSetBonuses ?? true;
        }

        // Now assign the build and invalidate caches
        this.selectedBuild = build;
        this.invalidateBuildCaches();
        this.cdr.markForCheck();
      });

    // Subscribe to upgrade plans to keep dropdown updated
    this.upgradePlanService.plans$
      .pipe(takeUntil(this.destroy$))
      .subscribe((plans) => {
        // Store plans locally so Angular knows to update the dropdown
        // Create new array reference to ensure change detection
        this.availablePlans = [...plans];
        this.cdr.markForCheck();
      });

    // Subscribe to artist credit changes with debounce
    this.artistCreditChange$
      .pipe(
        debounceTime(800), // Wait 800ms after user stops typing
        takeUntil(this.destroy$)
      )
      .subscribe(() => {
        this.onShareOptionChange();
      });

    // Load reference agents for the "Add Agent" modal
    this.agentService.agents$
      .pipe(takeUntil(this.destroy$))
      .subscribe((agents) => {
        this.referenceAgents = agents;
        this.referenceAgentsById = new Map(agents.map((a) => [a.id, a]));
        // Preload agent images
        this.preloadAgentImages(agents);
        this.cdr.markForCheck();
      });

    // Load reference W-Engines
    this.wEngineService.wEngines$
      .pipe(takeUntil(this.destroy$))
      .subscribe((wEngines) => {
        this.referenceWEngines = wEngines;
        // Preload W-Engine images
        this.preloadWEngineImages(wEngines);
        this.cdr.markForCheck();
      });

    // Load reference disc sets
    this.discSetService.discSets$
      .pipe(takeUntil(this.destroy$))
      .subscribe((discSets) => {
        this.referenceDiscSets = discSets;
        // Initialize cached filtered disc sets
        this.updateFilteredDiscSets();
        // Preload disc set images
        this.preloadDiscSetImages(discSets);
        this.cdr.markForCheck();
      });

    // Load user disc inventory
    this.discService.discs$
      .pipe(takeUntil(this.destroy$))
      .subscribe((discs) => {
        this.allDiscs = discs;
        // Update cached filtered discs whenever inventory changes
        this.updateFilteredDiscs();
        this.cdr.markForCheck();
      });

    // Set up debounced search for disc set name
    this.discSearchSubject$
      .pipe(debounceTime(150), distinctUntilChanged(), takeUntil(this.destroy$))
      .subscribe((searchTerm) => {
        this.debouncedDiscSearch = searchTerm;
        this.updateFilteredDiscSets();
        this.cdr.markForCheck();
      });

    // Set up debounced search for disc effects
    this.discEffectSearchSubject$
      .pipe(debounceTime(150), distinctUntilChanged(), takeUntil(this.destroy$))
      .subscribe((searchTerm) => {
        this.debouncedDiscEffectSearch = searchTerm;
        this.updateFilteredDiscSets();
        this.cdr.markForCheck();
      });

    // Set up debounced search for W-Engine name
    this.wengineSearchSubject$
      .pipe(debounceTime(300), distinctUntilChanged(), takeUntil(this.destroy$))
      .subscribe((searchTerm) => {
        this.debouncedWEngineSearch = searchTerm;
        this.cdr.markForCheck();
      });
  }

  ngOnDestroy() {
    this.destroy$.next();
    this.destroy$.complete();

    for (const id of this.pendingDomTimeouts) {
      clearTimeout(id);
    }
    this.pendingDomTimeouts.clear();
  }

  /**
   * setTimeout for deferred DOM work, cancelled automatically on destroy.
   */
  private deferDom(fn: () => void, delay: number): void {
    const id = setTimeout(() => {
      this.pendingDomTimeouts.delete(id);
      fn();
    }, delay);
    this.pendingDomTimeouts.add(id);
  }

  async selectBuild(build: AgentBuild) {
    this.buildService.selectBuild(build);
    this.clearFeedbackCache();

    // Reset In-Game Stats mode when switching agents to prevent weird display behavior
    if (this.inGameStatsMode) {
      this.inGameStatsMode = false;

      // Restore full stats mode for the build
      this.includeWEngineBonuses = true;
      this.includeMindscapeBonuses = true;
      this.includePassiveBonuses = true;
      this.includeSetBonuses = true;

      await this.buildService.updateBuild(build.id, {
        includeWEngineBonuses: true,
        includeMindscapeBonuses: true,
        includePassiveBonuses: true,
        includeSetBonuses: true,
        include4pcBonuses: true
      });

      this.cdr.markForCheck();
    }

    // Auto-scroll to agent name/build header on mobile when selecting an agent
    if (this.isMobile && this.buildHeader) {
      this.deferDom(() => {
        this.buildHeader?.nativeElement.scrollIntoView({
          behavior: 'smooth',
          block: 'start',
          inline: 'nearest'
        });
      }, 100);
    }
  }

  @HostListener('window:resize')
  checkIfMobile() {
    // Include tablets up to 1024px
    const wasMobile = this.isMobile;
    this.isMobile = window.innerWidth <= 1024;

    // Resize fires continuously while dragging a desktop window and on every
    // mobile URL-bar show/hide; only mark when we actually cross the breakpoint.
    if (wasMobile !== this.isMobile) {
      this.cdr.markForCheck();
    }
  }

  @HostListener('window:scroll')
  onWindowScroll() {
    if (!this.isMobile) return;

    // Only run change detection when the button actually toggles, not on every
    // scroll event - this component's template is large enough that a CD pass
    // per scroll frame is visible as jank on mobile.
    const shouldShow = window.pageYOffset > 300;
    if (shouldShow !== this.showScrollTopButton) {
      this.showScrollTopButton = shouldShow;
      this.cdr.markForCheck();
    }
  }

  scrollToTop() {
    // Scroll back to the agent list rather than the very top of the page - on
    // mobile the builds grid is what the user wants to get back to, and the
    // page header above it is not worth the extra scrolling.
    if (this.buildsGrid?.nativeElement) {
      this.buildsGrid.nativeElement.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
        inline: 'nearest',
      });
      return;
    }

    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  openAddAgentModal() {
    this.previouslyFocusedElement = document.activeElement as HTMLElement;
    this.showAddAgentModal = true;
    this.selectedAgentForAdd = null;
    // Focus first interactive element after modal renders
    this.deferDom(() => {
      const firstFocusable = document.querySelector(
        '.modal-content button, .modal-content input, .modal-content select',
      ) as HTMLElement;
      firstFocusable?.focus();
    }, 100);
  }

  closeAddAgentModal() {
    this.showAddAgentModal = false;
    this.selectedAgentForAdd = null;
    // Restore focus to previously focused element
    this.previouslyFocusedElement?.focus();
    this.previouslyFocusedElement = null;
  }

  acknowledgeAssumptions() {
    localStorage.setItem('assumptionsAcknowledged', 'true');
    this.showAssumptionsNotice = false;
    this.cdr.markForCheck();
  }

  selectAgentForAdd(agent: Agent) {
    this.selectedAgentForAdd = agent;
    this.cdr.markForCheck();
  }

  async addAgentBuild() {
    if (!this.selectedAgentForAdd || this.isProcessingAgentAction) {
      return;
    }

    // Check if this agent already has a build
    const existingBuild = this.builds.find(
      (b) => b.agentId === this.selectedAgentForAdd!.id,
    );
    if (existingBuild) {
      alert(
        `You already have a build for ${this.selectedAgentForAdd.name}. Each agent can only have one build.`,
      );
      return;
    }

    this.isProcessingAgentAction = true;

    try {
      const newBuild = await this.buildService.createBuild(
        this.selectedAgentForAdd,
        0,
      );
      this.closeAddAgentModal();
      this.selectBuild(newBuild);
    } catch (error) {
      console.error('Error creating build:', error);
      alert('Error creating build');
    } finally {
      this.isProcessingAgentAction = false;
      this.cdr.markForCheck();
    }
  }

  async deleteBuild(buildId: string, event: Event) {
    event.stopPropagation();

    this.showConfirmation(
      'Delete Build',
      'Are you sure you want to delete this build? This action cannot be undone.',
      async () => {
        try {
          await this.buildService.deleteBuild(buildId);
        } catch (error) {
          console.error('Error deleting build:', error);
          alert('Error deleting build');
        }
      },
      'Delete',
      'Cancel',
    );
  }

  async onBuildDrop(event: CdkDragDrop<AgentBuild[]>) {
    if (event.previousIndex === event.currentIndex) {
      return;
    }

    // Reorder the builds array
    moveItemInArray(this.builds, event.previousIndex, event.currentIndex);

    // Update the order in the build service
    await this.buildService.reorderBuilds(this.builds);

    this.cdr.markForCheck();
  }

  // Mobile-friendly reordering methods
  async moveBuildUp(index: number, event: Event) {
    event.stopPropagation();
    event.preventDefault();
    if (index <= 0 || index >= this.builds.length) return;

    // Work directly with service's internal array to avoid double updates
    const currentBuilds = [...this.builds];
    moveItemInArray(currentBuilds, index, index - 1);
    await this.buildService.reorderBuilds(currentBuilds);
    // Service subscription will update this.builds automatically
  }

  async moveBuildDown(index: number, event: Event) {
    event.stopPropagation();
    event.preventDefault();
    if (index < 0 || index >= this.builds.length - 1) return;

    // Work directly with service's internal array to avoid double updates
    const currentBuilds = [...this.builds];
    moveItemInArray(currentBuilds, index, index + 1);
    await this.buildService.reorderBuilds(currentBuilds);
    // Service subscription will update this.builds automatically
  }

  toggleMindscape(level: number) {
    if (!this.selectedBuild) return;

    // Mindscape levels work cumulatively (M1 through M6)
    // - Clicking a level ON: activates that level and all previous levels (M1 through that level)
    // - Clicking a level OFF: deactivates that level and all higher levels (keeps lower ones)
    let newLevel: number;

    if (this.selectedBuild.mindscapeLevel >= level) {
      // Clicking an active mindscape - deselect it and all above it
      newLevel = level - 1;
    } else {
      // Clicking an inactive mindscape - select up to this level
      newLevel = level;
    }

    this.buildService.updateBuild(this.selectedBuild.id, {
      mindscapeLevel: newLevel,
    });
    this.cdr.markForCheck();
  }

  async onWEngineBonusesToggle() {
    // Update build with new toggle state and recalculate
    if (this.selectedBuild) {
      await this.buildService.updateBuild(this.selectedBuild.id, {
        includeWEngineBonuses: this.includeWEngineBonuses,
      });
      this.clearScoreCaches(); // OPTIMIZATION: Clear caches when stats change
    }
  }

  async onMindscapeBonusesToggle() {
    // Update build with new toggle state and recalculate
    if (this.selectedBuild) {
      await this.buildService.updateBuild(this.selectedBuild.id, {
        includeMindscapeBonuses: this.includeMindscapeBonuses,
      });
      this.clearScoreCaches(); // OPTIMIZATION: Clear caches when stats change
    }
  }

  async onPassiveBonusesToggle() {
    // Update build with new toggle state and recalculate
    if (this.selectedBuild) {
      await this.buildService.updateBuild(this.selectedBuild.id, {
        includePassiveBonuses: this.includePassiveBonuses,
      });
      this.clearScoreCaches(); // OPTIMIZATION: Clear caches when stats change
    }
  }

  async onSetBonusesToggle() {
    // Update build with new toggle state and recalculate
    if (this.selectedBuild) {
      await this.buildService.updateBuild(this.selectedBuild.id, {
        includeSetBonuses: this.includeSetBonuses,
      });
      this.clearScoreCaches(); // OPTIMIZATION: Clear caches when stats change
    }
  }

  async toggleInGameStatsMode() {
    // ngModelChange fires after the value is already updated, so don't toggle again
    if (this.inGameStatsMode) {
      // In-game mode: Enable base stats + W-Engine base/substat + disc stats + 2pc only
      this.includeWEngineBonuses = false; // Disable refinement bonuses
      this.includeMindscapeBonuses = false;
      this.includePassiveBonuses = false;
      this.includeSetBonuses = true; // Enable 2pc

      if (this.selectedBuild) {
        await this.buildService.updateBuild(this.selectedBuild.id, {
          includeWEngineBonuses: false,
          includeMindscapeBonuses: false,
          includePassiveBonuses: false,
          includeSetBonuses: true,
          include4pcBonuses: false // Disable 4pc
        });
      }
    } else {
      // Full mode: Enable all bonuses
      this.includeWEngineBonuses = true;
      this.includeMindscapeBonuses = true;
      this.includePassiveBonuses = true;
      this.includeSetBonuses = true;

      if (this.selectedBuild) {
        await this.buildService.updateBuild(this.selectedBuild.id, {
          includeWEngineBonuses: true,
          includeMindscapeBonuses: true,
          includePassiveBonuses: true,
          includeSetBonuses: true,
          include4pcBonuses: true
        });
      }
    }

    this.clearScoreCaches();
    this.cdr.markForCheck();
  }

  isDiscEnabled(slot: DiscSlot): boolean {
    if (!this.selectedBuild) return true;
    // Default to true if not explicitly set
    return this.selectedBuild.enabledDiscs?.[slot] ?? true;
  }

  async onDiscToggle(slot: DiscSlot) {
    if (!this.selectedBuild) return;

    // Initialize enabledDiscs if it doesn't exist
    if (!this.selectedBuild.enabledDiscs) {
      this.selectedBuild.enabledDiscs = {};
    }

    // Toggle the disc's enabled state
    const currentState = this.selectedBuild.enabledDiscs[slot] ?? true;
    const newState = !currentState;

    // Update the enabledDiscs object
    const updatedEnabledDiscs = {
      ...this.selectedBuild.enabledDiscs,
      [slot]: newState,
    };

    // Update build with new enabled state and recalculate stats
    await this.buildService.updateBuild(this.selectedBuild.id, {
      enabledDiscs: updatedEnabledDiscs,
    });
    this.clearScoreCaches(); // OPTIMIZATION: Clear caches when disc is toggled
  }

  async equipWEngine(wEngine: WEngine | undefined) {
    if (!this.selectedBuild || !wEngine) return;

    try {
      await this.buildService.equipWEngine(this.selectedBuild.id, wEngine);
    } catch (error) {
      console.error('Error equipping W-Engine:', error);
    }
  }

  async onWEngineSelect(wEngineId: string) {
    if (!this.selectedBuild || this.isProcessingWEngineAction) return;

    this.isProcessingWEngineAction = true;

    try {
      if (!wEngineId || wEngineId === '') {
        // Unequip if empty value selected
        await this.buildService.unequipWEngine(this.selectedBuild.id);

        // Wait a tick for the subscription to update
        await new Promise((resolve) => setTimeout(resolve, 50));

        this.showWEnginePicker = false;
        return;
      }

      const wEngine = this.referenceWEngines.find((w) => w.id === wEngineId);
      if (wEngine) {
        await this.equipWEngine(wEngine);
        this.showWEnginePicker = false;
      }
    } finally {
      this.isProcessingWEngineAction = false;
    }
  }

  async setWEngineRefinement(level: number) {
    if (!this.selectedBuild) return;

    try {
      await this.buildService.updateBuild(this.selectedBuild.id, {
        wEngineRefinement: level,
      });

      // Refresh the selected build
      const updatedBuild = this.buildService.getBuildById(
        this.selectedBuild.id,
      );
      if (updatedBuild) {
        this.selectedBuild = updatedBuild;
      }
    } catch (error) {
      console.error('Error setting W-Engine refinement:', error);
    }
  }

  /**
   * Build types this agent has weight profiles for. Empty or single-entry means
   * there is nothing to choose between, so the pin control stays hidden.
   */
  getAvailableBuildTypes(): string[] {
    if (!this.selectedBuild) return [];
    return this.scoringService.getAvailableBuildTypes(this.selectedBuild.agentId);
  }

  hasMultipleBuildTypes(): boolean {
    return this.getAvailableBuildTypes().length > 1;
  }

  /**
   * What scoring currently resolves to, whether pinned or auto-detected.
   * Used to show the user which profile 'Auto' actually picked.
   */
  getActiveBuildType(): string {
    if (!this.selectedBuild) return 'CRIT';
    const equippedDiscs = Object.values(
      this.selectedBuild.equippedDiscs || {},
    ).filter((d) => d) as Disc[];
    return this.scoringService.resolveBuildType(
      equippedDiscs,
      this.selectedBuild.agentId,
      this.selectedBuild.preferredBuildType,
    );
  }

  // Tap-to-reveal state for the build type explanation. Needed because `title`
  // tooltips never fire on touch devices, where this hint matters just as much.
  showBuildTypeHint = false;

  /**
   * Explanatory tooltip for the build type control. Mentions auto-detection only
   * while the build is still unpinned.
   */
  getBuildTypeHint(): string {
    const base = 'Disc ratings and stat weights are based on this profile.';
    return this.selectedBuild?.preferredBuildType
      ? base
      : `${base} Auto-detected from your equipped discs - select one to lock it in.`;
  }

  /**
   * Pin a scoring profile. Until the user picks one the build stays on
   * auto-detection - the UI simply highlights whatever detection resolved.
   */
  async setPreferredBuildType(buildType: string) {
    if (!this.selectedBuild) return;
    // Already pinned to this type - nothing to do. Note an unpinned build whose
    // detection matches still writes, so clicking the highlighted option commits it.
    if (this.selectedBuild.preferredBuildType === buildType) return;

    await this.buildService.updateBuild(this.selectedBuild.id, {
      preferredBuildType: buildType,
    });
    this.clearScoreCaches();
    this.clearFeedbackCache();
    this.cdr.markForCheck();
  }

  getSpecialtyIcon(specialty: string): string {
    const specialtyMap: { [key: string]: string } = {
      Attack: 'assets/data/images/roles/IconAttackType.webp',
      Stun: 'assets/data/images/roles/IconStun.webp',
      Anomaly: 'assets/data/images/roles/IconAnomaly.webp',
      Support: 'assets/data/images/roles/IconSupport.webp',
      Defense: 'assets/data/images/roles/IconDefense.webp',
      Rupture: 'assets/data/images/roles/IconRupture.webp',
      Armorer: 'assets/data/images/roles/IconArmorer.webp',
    };
    return (
      specialtyMap[specialty] || 'assets/data/images/roles/IconAttackType.webp'
    );
  }

  getFilteredAgents(): Agent[] {
    const elementFiltersKey = Array.from(this.agentElementFilters).sort().join(',');
    const specialtyFiltersKey = Array.from(this.agentSpecialtyFilters).sort().join(',');
    const searchKey = this.agentSearchTerm.toLowerCase().trim();
    const filterKey = `${this.referenceAgents.length}|${elementFiltersKey}|${specialtyFiltersKey}|${this.agentElementFilter}|${this.agentSpecialtyFilter}|${this.agentRarityFilter}|${this.agentSortBy}|${searchKey}`;
    if (this.cachedFilteredAgents && this.lastAgentFilterKey === filterKey) {
      return this.cachedFilteredAgents;
    }

    // OPTIMIZED: Single-pass filtering with multi-select support
    const filtered = this.referenceAgents.filter((a) => {
      // Search term filter (searches name, element, specialty)
      if (searchKey) {
        const nameMatch = a.name.toLowerCase().includes(searchKey);
        const elementMatch = a.element.toLowerCase().includes(searchKey);
        const specialtyMatch = a.specialty.toLowerCase().includes(searchKey);
        if (!nameMatch && !elementMatch && !specialtyMatch) {
          return false;
        }
      }
      // Multi-select element filter (desktop) - if any selected, agent must match one of them
      if (this.agentElementFilters.size > 0 && !this.agentElementFilters.has(a.element)) {
        return false;
      }
      // Single-select element filter (mobile fallback)
      if (this.agentElementFilter && a.element !== this.agentElementFilter) {
        return false;
      }
      // Multi-select specialty filter (desktop) - if any selected, agent must match one of them
      if (this.agentSpecialtyFilters.size > 0 && !this.agentSpecialtyFilters.has(a.specialty)) {
        return false;
      }
      // Single-select specialty filter (mobile fallback)
      if (this.agentSpecialtyFilter && a.specialty !== this.agentSpecialtyFilter) {
        return false;
      }
      // Rarity filter (both desktop and mobile)
      if (this.agentRarityFilter && a.rarity !== this.agentRarityFilter) {
        return false;
      }
      return true;
    });

    this.cachedFilteredAgents = this.sortAgents(filtered);
    this.lastAgentFilterKey = filterKey;
    return this.cachedFilteredAgents;
  }

  // Toggle filter selection for desktop icon filters
  toggleElementFilter(element: string): void {
    if (this.agentElementFilters.has(element)) {
      this.agentElementFilters.delete(element);
    } else {
      this.agentElementFilters.add(element);
    }
    this.cdr.markForCheck();
  }

  toggleSpecialtyFilter(specialty: string): void {
    if (this.agentSpecialtyFilters.has(specialty)) {
      this.agentSpecialtyFilters.delete(specialty);
    } else {
      this.agentSpecialtyFilters.add(specialty);
    }
    this.cdr.markForCheck();
  }

  sortAgents(agents: Agent[]): Agent[] {
    const sorted = [...agents];

    switch (this.agentSortBy) {
      case 'name':
        sorted.sort((a, b) => a.name.localeCompare(b.name));
        break;
      case 'element':
        sorted.sort((a, b) => a.element.localeCompare(b.element));
        break;
      case 'specialty':
        sorted.sort((a, b) => a.specialty.localeCompare(b.specialty));
        break;
      case 'rarity':
        sorted.sort((a, b) => {
          const rarityOrder: { [key: string]: number } = { S: 2, A: 1 };
          return (rarityOrder[b.rarity] || 0) - (rarityOrder[a.rarity] || 0);
        });
        break;
    }

    return sorted;
  }

  getFilteredWEngines(): WEngine[] {
    const filterKey = `${this.referenceWEngines.length}|${this.wengineSpecialtyFilter}|${this.wengineRarityFilter}|${this.debouncedWEngineSearch}|${this.wengineSortBy}`;
    if (this.cachedFilteredWEngines && this.lastWEngineFilterKey === filterKey) {
      return this.cachedFilteredWEngines;
    }

    // OPTIMIZED: Single-pass filtering instead of 3 sequential filters
    // Pre-compute lowercase search term outside the loop
    const searchLower = this.debouncedWEngineSearch?.toLowerCase();

    const filtered = this.referenceWEngines.filter((w) => {
      if (this.wengineSpecialtyFilter && w.specialty !== this.wengineSpecialtyFilter) {
        return false;
      }
      if (this.wengineRarityFilter && w.rarity !== this.wengineRarityFilter) {
        return false;
      }
      if (searchLower &&
          !w.name.toLowerCase().includes(searchLower) &&
          !w.specialty.toLowerCase().includes(searchLower)) {
        return false;
      }
      return true;
    });

    this.cachedFilteredWEngines = this.sortWEngines(filtered);
    this.lastWEngineFilterKey = filterKey;
    return this.cachedFilteredWEngines;
  }

  sortWEngines(wengines: WEngine[]): WEngine[] {
    const sorted = [...wengines];

    switch (this.wengineSortBy) {
      case 'name':
        sorted.sort((a, b) => a.name.localeCompare(b.name));
        break;
      case 'rarity':
        sorted.sort((a, b) => {
          const rarityOrder: { [key: string]: number } = { S: 2, A: 1, B: 0 };
          return (rarityOrder[b.rarity] || 0) - (rarityOrder[a.rarity] || 0);
        });
        break;
      case 'atk':
        sorted.sort((a, b) => (b.baseAtk || 0) - (a.baseAtk || 0));
        break;
    }

    return sorted;
  }

  isWEngineSpecialtyMatch(): boolean {
    if (!this.selectedBuild || !this.selectedBuild.equippedWEngine) {
      return false;
    }

    const agent = this.referenceAgentsById.get(this.selectedBuild!.agentId);
    if (!agent) {
      return false;
    }

    return agent.specialty === this.selectedBuild!.equippedWEngine!.specialty;
  }

  // OPTIMIZATION: Key that changes whenever build state changes — used to invalidate all build-dependent caches
  private getBuildStateKey(): string {
    if (!this.selectedBuild) return '';
    const discUids = Object.entries(this.selectedBuild.equippedDiscs || {})
      .filter(([, d]) => d)
      .map(([slot, d]) => `${slot}:${d!.uid}`)
      .sort()
      .join(',');
    return `${this.selectedBuild.id}|${this.selectedBuild.equippedWEngine?.id || ''}|${this.selectedBuild.wEngineRefinement || 1}|${this.selectedBuild.mindscapeLevel || 0}|${discUids}|${this.selectedBuild.enabledDiscs ? JSON.stringify(this.selectedBuild.enabledDiscs) : ''}|${this.selectedBuild.preferredBuildType || ''}`;
  }

  getWEngineRefinementBonuses(): Array<{
    name: string;
    value: string;
    isPercent: boolean;
  }> {
    const key = this.getBuildStateKey();
    if (this.cachedWEngineRefinementBonuses && this.lastBuildStateKey === key) {
      return this.cachedWEngineRefinementBonuses;
    }
    this.cachedWEngineRefinementBonuses = this.computeWEngineRefinementBonuses();
    this.lastBuildStateKey = key;
    return this.cachedWEngineRefinementBonuses;
  }

  private computeWEngineRefinementBonuses(): Array<{
    name: string;
    value: string;
    isPercent: boolean;
  }> {
    if (
      !this.selectedBuild ||
      !this.selectedBuild.equippedWEngine ||
      !this.selectedBuild.equippedWEngine.effect.properties
    ) {
      return [];
    }

    const refinementKey = `W${this.selectedBuild.wEngineRefinement}` as
      | 'W1'
      | 'W2'
      | 'W3'
      | 'W4'
      | 'W5';

    return this.selectedBuild.equippedWEngine.effect.properties.map((prop) => {
      const value = prop.values[refinementKey];
      const isPercent =
        prop.type !== 'Impact' &&
        prop.type !== 'Anomaly_Proficiency' &&
        prop.type !== 'Sheer_Force' &&
        prop.type !== 'Sheer Force';

      return {
        name: prop.name,
        value: value.toFixed(1),
        isPercent: isPercent,
      };
    });
  }

  private async loadMindscapeData(): Promise<void> {
    try {
      this.mindscapeData = await firstValueFrom(
        this.http.get<MindscapeData>(versionedUrl('assets/data/mindscape-stats.json'))
      );
    } catch (error) {
      console.error('Failed to load mindscape data:', error);
    }
  }

  getMindscapeBonuses(): Array<{
    level: number;
    name: string;
    stats: Array<{ name: string; value: string; isPercent: boolean }>;
  }> {
    const key = this.getBuildStateKey();
    if (this.cachedMindscapeBonuses && this.lastBuildStateKey === key) {
      return this.cachedMindscapeBonuses;
    }
    this.cachedMindscapeBonuses = this.computeMindscapeBonuses();
    this.lastBuildStateKey = key;
    return this.cachedMindscapeBonuses;
  }

  private computeMindscapeBonuses(): Array<{
    level: number;
    name: string;
    stats: Array<{ name: string; value: string; isPercent: boolean }>;
  }> {
    if (!this.selectedBuild || this.selectedBuild.mindscapeLevel === 0) {
      return [];
    }

    const agent = this.referenceAgentsById.get(this.selectedBuild!.agentId);
    if (!agent) {
      return [];
    }

    // Use mindscape-stats.json as the source of truth
    if (!this.mindscapeData) {
      return [];
    }

    const agentMindscapes = this.mindscapeData.mindscapes[agent.id];
    if (!agentMindscapes) {
      return [];
    }

    const result: Array<{
      level: number;
      name: string;
      stats: Array<{ name: string; value: string; isPercent: boolean }>;
    }> = [];

    // Iterate through all unlocked mindscape levels
    for (let level = 1; level <= this.selectedBuild.mindscapeLevel; level++) {
      const bonuses = agentMindscapes[level];
      if (!bonuses || bonuses.length === 0) {
        continue;
      }

      // Get the name from the first bonus (all bonuses in same level should have same name)
      const mindscapeName = bonuses[0].name || `M${level}`;

      const stats = bonuses.map((bonus) => {
        const isPercent = bonus.format === '%';

        let displayName: string;
        switch (bonus.type) {
          case 'ATK%':
            displayName = 'ATK';
            break;
          case 'HP%':
            displayName = 'HP';
            break;
          case 'DEF%':
            displayName = 'DEF';
            break;
          case 'CRIT_Rate':
            displayName = 'CRIT Rate';
            break;
          case 'CRIT_DMG':
            displayName = 'CRIT DMG';
            break;
          case 'PEN_Ratio':
            displayName = 'PEN Ratio';
            break;
          case 'Energy_Regen':
            displayName = 'Energy Regen';
            break;
          case 'Anomaly_Proficiency':
            displayName = 'Anomaly Proficiency';
            break;
          case 'Anomaly_Mastery':
            displayName = 'Anomaly Mastery';
            break;
          case 'Impact':
            displayName = 'Impact';
            break;
          default:
            displayName = bonus.type;
            break;
        }

        return {
          name: displayName,
          value: bonus.value.toFixed(1),
          isPercent: isPercent,
        };
      });

      result.push({
        level: level,
        name: mindscapeName,
        stats: stats,
      });
    }

    return result;
  }

  getPassiveBonuses(): Array<{
    name: string;
    value: string;
    isPercent: boolean;
  }> {
    const key = this.getBuildStateKey();
    if (this.cachedPassiveBonuses && this.lastBuildStateKey === key) {
      return this.cachedPassiveBonuses;
    }
    this.cachedPassiveBonuses = this.computePassiveBonuses();
    this.lastBuildStateKey = key;
    return this.cachedPassiveBonuses;
  }

  private computePassiveBonuses(): Array<{
    name: string;
    value: string;
    isPercent: boolean;
  }> {
    if (!this.selectedBuild) {
      return [];
    }

    const agent = this.referenceAgentsById.get(this.selectedBuild!.agentId);
    if (!agent || !agent.scoring?.buffs) {
      return [];
    }

    const stats = this.selectedBuild.calculatedStats;

    // Calculate stats WITHOUT passive bonuses AND without W-Engine refinement bonuses for display purposes
    // This ensures the passive bonus display matches what the stat calculator actually uses
    // (The stat calculator uses pre-refinement stats for passive conversions)
    const statsWithoutPassives = this.statCalculator.calculateFinalStats(
      agent,
      60,
      this.selectedBuild.equippedWEngine || null,
      this.selectedBuild.equippedDiscs,
      this.selectedBuild.mindscapeLevel,
      this.selectedBuild.wEngineRefinement,
      false, // includeWEngineBonuses = false (to exclude refinement bonuses from passive calculation)
      this.selectedBuild.includeMindscapeBonuses ?? true,
      false, // includePassiveBonuses = false
      this.selectedBuild.enabledDiscs || {},
      this.selectedBuild.includeSetBonuses ?? true,
      this.selectedBuild.include4pcBonuses ?? true
    );

    // First pass: calculate all buff values
    const calculatedBuffs = agent.scoring.buffs
      .map((buff) => {
        const isPercent = buff.format === '%';
        let displayValue = buff.value;

        // Calculate conditional bonuses based on stats WITHOUT passive bonuses
        // This matches the behavior in stat-calculator.service.ts where conditions use pre-refinement values
        if (buff.condition && statsWithoutPassives) {
          const sourceStat = this.getStatValueFromStats(statsWithoutPassives, buff.condition.sourceStat);
          const excess = Math.max(0, sourceStat - buff.condition.threshold);
          let calculatedValue = excess * buff.condition.ratio;

          // Apply cap if specified
          if (buff.condition.cap !== undefined) {
            calculatedValue = Math.min(calculatedValue, buff.condition.cap);
          }

          displayValue = String(Math.round(calculatedValue * 10) / 10);
        }

        let displayName: string | undefined;
        switch (buff.type) {
          case 'ATKBonus':
            displayName = 'ATK';
            break;
          case 'HPBonus':
            displayName = 'HP';
            break;
          case 'DEFBonus':
            displayName = 'DEF';
            break;
          case 'CRITRateBonus':
            displayName = 'CRIT Rate';
            break;
          case 'CRITDMGBonus':
            displayName = 'CRIT DMG';
            break;
          case 'PENRatioBonus':
            displayName = 'PEN Ratio';
            break;
          case 'AnomalyProficiencyBonus':
          case 'AnomalyProficiency':
            displayName = 'Anomaly Proficiency';
            break;
          case 'AnomalyMasteryBonus':
          case 'AnomalyMastery':
            displayName = 'Anomaly Mastery';
            break;
          case 'ImpactBonus':
            displayName = 'Impact';
            break;
          case 'EnergyRegenBonus':
            displayName = 'Energy Regen';
            break;
        }

        if (!displayName) {
          return;
        }

        return {
          name: displayName,
          value: parseFloat(displayValue),
          isPercent: isPercent,
        };
      })
      .filter(
        (b): b is { name: string; value: number; isPercent: boolean } =>
          b !== undefined,
      );

    // Second pass: combine buffs with same name and format
    const combined = new Map<string, { name: string; value: number; isPercent: boolean }>();

    for (const buff of calculatedBuffs) {
      const key = `${buff.name}:${buff.isPercent}`;
      const existing = combined.get(key);

      if (existing) {
        existing.value += buff.value;
      } else {
        combined.set(key, { ...buff });
      }
    }

    // Convert back to array and format values as strings
    return Array.from(combined.values()).map(buff => ({
      name: buff.name,
      value: String(Math.round(buff.value * 10) / 10),
      isPercent: buff.isPercent,
    }));
  }

  private getStatValueFromStats(stats: any, statKey: string): number {
    const statMap: { [key: string]: string } = {
      'hp': 'hp',
      'atk': 'atk',
      'def': 'def',
      'impact': 'impact',
      'anomalyMastery': 'anomalyMastery',
      'critRate': 'critRate',
      'critDmg': 'critDmg',
      'anomalyProficiency': 'anomalyProficiency',
      'pen': 'pen',
      'penRatio': 'penRatio',
      'energyRegen': 'energyRegen'
    };

    const mappedKey = statMap[statKey];
    return mappedKey ? stats[mappedKey] : 0;
  }

  getSubstatBreakdown(): Array<{
    name: string;
    value: string;
    isPercent: boolean;
    rollCount: number;
    isPriority: boolean;
  }> {
    const key = this.getBuildStateKey();
    if (this.cachedSubstatBreakdown && this.lastBuildStateKey === key) {
      return this.cachedSubstatBreakdown.breakdown;
    }
    this.cachedSubstatBreakdown = this.computeSubstatBreakdown();
    this.lastBuildStateKey = key;
    return this.cachedSubstatBreakdown.breakdown;
  }

  getTotalEffectiveSubstats(): number {
    const key = this.getBuildStateKey();
    if (this.cachedSubstatBreakdown && this.lastBuildStateKey === key) {
      return this.cachedSubstatBreakdown.totalEffectiveSubstats;
    }
    this.cachedSubstatBreakdown = this.computeSubstatBreakdown();
    this.lastBuildStateKey = key;
    return this.cachedSubstatBreakdown.totalEffectiveSubstats;
  }

  private computeSubstatBreakdown(): {
    breakdown: Array<{
      name: string;
      value: string;
      isPercent: boolean;
      rollCount: number;
      isPriority: boolean;
    }>;
    totalEffectiveSubstats: number;
  } {
    if (!this.selectedBuild || !this.selectedBuild.equippedDiscs) {
      return { breakdown: [], totalEffectiveSubstats: 0 };
    }

    const substatTotals: { [key: string]: number } = {};
    const rollCounts: { [key: string]: number } = {};
    const enabledDiscs = this.selectedBuild.enabledDiscs || {};

    // Resolve priority stats against the build type the user pinned (or that was
    // auto-detected), so effective substats match the stats we highlight. Dual-build
    // agents value different stats per profile - a flat per-agent list cannot.
    const equippedDiscsList = Object.values(
      this.selectedBuild.equippedDiscs || {},
    ).filter((d) => d) as Disc[];
    const buildWeights = this.scoringService.getBuildStatWeights(
      this.selectedBuild.agentId,
      this.scoringService.resolveBuildType(
        equippedDiscsList,
        this.selectedBuild.agentId,
        this.selectedBuild.preferredBuildType,
      ),
    );

    const agentBreakpoints = this.scoringService.getAgentBreakpoints(
      this.selectedBuild.agentId,
    );
    // Any stat the build values at all counts as effective, matching how the game
    // and HoYoLAB report effective substats - low-weight stats like flat ATK still
    // contribute. Agents with no weights fall back to the breakpoints list, as
    // isPrioritySubstat() does.
    const priorityStats =
      Object.keys(buildWeights).length > 0
        ? Object.keys(buildWeights).filter((stat) => buildWeights[stat] > 0)
        : agentBreakpoints?.priorityStats || [];

    Object.entries(this.selectedBuild.equippedDiscs).forEach(([slot, disc]) => {
      const isEnabled = enabledDiscs[slot] ?? true;

      if (disc && disc.subStats && isEnabled) {
        disc.subStats.forEach((subStat) => {
          if (!substatTotals[subStat.type]) {
            substatTotals[subStat.type] = 0;
            rollCounts[subStat.type] = 0;
          }
          substatTotals[subStat.type] += subStat.value;
          const rollCount =
            subStat.rolls || calculateRollCount(subStat.type, subStat.value);
          rollCounts[subStat.type] += rollCount;
        });
      }
    });

    const result = Object.entries(substatTotals).map(([type, value]) => {
      const isPercent =
        type.includes('%') ||
        ['CRIT_Rate', 'CRIT_DMG', 'HP%', 'ATK%', 'DEF%'].includes(type);

      let displayName: string;
      switch (type) {
        case 'HP':
          displayName = 'Flat HP';
          break;
        case 'HP%':
          displayName = 'HP';
          break;
        case 'ATK':
          displayName = 'Flat ATK';
          break;
        case 'ATK%':
          displayName = 'ATK';
          break;
        case 'DEF':
          displayName = 'Flat DEF';
          break;
        case 'DEF%':
          displayName = 'DEF';
          break;
        case 'CRIT_Rate':
          displayName = 'CRIT Rate';
          break;
        case 'CRIT_DMG':
          displayName = 'CRIT DMG';
          break;
        case 'Anomaly_Proficiency':
          displayName = 'Anomaly Proficiency';
          break;
        case 'Anomaly_Mastery':
          displayName = 'Anomaly Mastery';
          break;
        case 'PEN':
          displayName = 'PEN';
          break;
        case 'Impact':
          displayName = 'Impact';
          break;
        case 'Energy_Regen':
          displayName = 'Energy Regen';
          break;
        default:
          displayName = type;
      }

      // Anything the resolved priority list names is highlighted and counted,
      // flat stats included - the list already reflects what the build values.
      const isPriority = priorityStats.some((priorityStat: string) => {
        const normalizedType = type.replace(/_/g, ' ').toLowerCase();
        const normalizedPriority = priorityStat
          .replace(/_/g, ' ')
          .toLowerCase();
        return (
          normalizedType === normalizedPriority ||
          displayName.toLowerCase() === normalizedPriority
        );
      });

      return {
        name: displayName,
        value: value.toFixed(1),
        isPercent: isPercent,
        rollCount: rollCounts[type] || 0,
        isPriority: isPriority,
        originalType: type, // Keep the original type for proper matching in share image
      };
    });

    const percentOrder = ['ATK', 'HP', 'DEF', 'CRIT Rate', 'CRIT DMG'];

    const sortedBreakdown = result.sort((a, b) => {
      if (a.isPercent && !b.isPercent) return -1;
      if (!a.isPercent && b.isPercent) return 1;

      if (a.isPercent && b.isPercent) {
        const aIndex = percentOrder.indexOf(a.name);
        const bIndex = percentOrder.indexOf(b.name);

        if (aIndex !== -1 && bIndex !== -1) {
          return aIndex - bIndex;
        }
        if (aIndex !== -1) return -1;
        if (bIndex !== -1) return 1;
        return a.name.localeCompare(b.name);
      }

      return a.name.localeCompare(b.name);
    });

    // Calculate total effective substats (sum of roll counts for priority stats only)
    const totalEffectiveSubstats = sortedBreakdown
      .filter(stat => stat.isPriority)
      .reduce((sum, stat) => sum + stat.rollCount, 0);

    return {
      breakdown: sortedBreakdown,
      totalEffectiveSubstats: totalEffectiveSubstats,
    };
  }

  getEquippedDiscsCount(build: AgentBuild): number {
    return Object.keys(build.equippedDiscs).length;
  }

  /**
   * Whether a modal is covering the whole page.
   *
   * The main view stays mounted behind every modal - visually hidden by the
   * overlay, but still re-rendered by Angular on every keystroke and click
   * inside the modal. That is ~250 bindings of invisible work per interaction,
   * and it is why the pickers felt sluggish no matter how much the modals
   * themselves were optimised.
   *
   * Only full-screen modals are listed. Confirm, info and update dialogs sit
   * over the page rather than replacing it, so the page behind them has to
   * keep rendering.
   *
   * showWEnginePicker is deliberately absent: it is an inline expanding panel
   * within the main view, not an overlay, so listing it here would unmount the
   * section that contains it.
   */
  isFullScreenModalOpen(): boolean {
    return (
      this.showAddAgentModal ||
      this.showDiscPicker ||
      this.showDiscForm ||
      this.showShareModal ||
      this.showCompareModal ||
      this.showLoadoutsModal ||
      this.showEnkaImportModal
    );
  }

  // Helper to get agent rank display
  // Helper to get agent icon
  getAgentIcon(agentId: string): string | undefined {
    const agent = this.referenceAgentsById.get(agentId);
    return agent?.icon;
  }

  /**
   * Small portrait for list/grid views. Falls back to the full-size art so a
   * missing thumbnail is only slow, never a broken image.
   */
  getAgentIconThumb(agentId: string): string | undefined {
    const agent = this.referenceAgentsById.get(agentId);
    return agent?.iconThumb || agent?.icon;
  }

  // Helper to get agent element icon (with special element support)
  getAgentElementIcon(agentId: string): string | undefined {
    const agent = this.referenceAgentsById.get(agentId);
    if (!agent) return undefined;

    // Use special element icon if available, otherwise use standard element icon
    if (agent.specialElementIcon) {
      return this.dataMappingService.getElementIconPath(
        agent.specialElementIcon,
      );
    }
    return agent.elementIcon;
  }

  // Helper to get agent rarity
  getAgentRarity(agentId: string): 'A' | 'S' | undefined {
    const agent = this.referenceAgentsById.get(agentId);
    return agent?.rarity;
  }

  // Helper to get agent element
  getAgentElement(agentId: string): string | undefined {
    const agent = this.referenceAgentsById.get(agentId);
    return agent?.element;
  }

  // Helper to get agent specialty
  getAgentSpecialty(agentId: string): string | undefined {
    const agent = this.referenceAgentsById.get(agentId);
    return agent?.specialty;
  }

  // Helper to get agent specialty icon
  getAgentSpecialtyIcon(agentId: string): string | undefined {
    const agent = this.referenceAgentsById.get(agentId);
    return agent?.specialtyIcon;
  }

  // Helper to calculate dynamic font size based on name length
  getAgentNameFontSize(name: string): string {
    const baseSize = 0.75; // em
    const minSize = 0.45; // em
    const comfortableLength = 12; // characters before scaling starts

    if (name.length <= comfortableLength) {
      return `${baseSize}em`;
    }

    // Scale down for longer names
    // For every character over comfortableLength, reduce font size by 4%
    const overageChars = name.length - comfortableLength;
    const reductionFactor = 1 - (overageChars * 0.04);
    const scaledSize = Math.max(minSize, baseSize * reductionFactor);

    return `${scaledSize}em`;
  }

  // Disc management methods
  openDiscPicker(slot: DiscSlot) {
    if (!this.selectedBuild) return;
    this.selectedDiscSlot = slot;
    this.showDiscPicker = true;
    // Update filtered disc sets and discs when opening picker
    this.updateFilteredDiscSets();
    this.updateFilteredDiscs();
    this.cdr.markForCheck();
  }

  openDiscEdit(slot: DiscSlot, event?: Event) {
    if (event) {
      event.stopPropagation();
    }
    if (!this.selectedBuild) return;

    // Get the currently equipped disc for this slot
    const equippedDisc = this.selectedBuild.equippedDiscs[slot];
    if (!equippedDisc) return;

    // Find the disc set
    const discSet = this.referenceDiscSets.find(
      (ds) => ds.name === equippedDisc.set,
    );
    if (!discSet) return;

    // Set edit mode state
    this.isEditMode = true;
    this.editingDiscUid = equippedDisc.uid;
    this.selectedDiscSlot = slot;
    this.selectedDiscSetForCreation = discSet;

    // Pre-populate form data with existing disc stats
    // Always ensure we have 4 substat slots
    const existingSubStats = equippedDisc.subStats.map((s) => ({
      type: s.type,
      value: s.value as string | number, // Keep as number for display
    }));

    // Pad with empty substats to always have 4 slots
    while (existingSubStats.length < 4) {
      existingSubStats.push({ type: '' as SubStatType, value: '' });
    }

    this.discFormData = {
      mainStatType: equippedDisc.mainStat.type,
      mainStatValue: equippedDisc.mainStat.value, // Keep as number for display
      subStats: existingSubStats,
    };

    // Open the form directly (skip picker)
    this.showDiscForm = true;
    this.showDiscPicker = false;
    this.cdr.markForCheck();
  }

  closeDiscPicker() {
    this.showDiscPicker = false;
    this.selectedDiscSlot = null;
    this.cdr.markForCheck();
  }

  // OPTIMIZATION: Clear score caches when build changes
  private clearScoreCaches(): void {
    this.discScoreCache.clear();
    this.buildScoreCache.clear();
    this.prioritySubstatCache = null;
    this.statCalculator.clearCache();
    this.invalidateBuildCaches();
  }

  // OPTIMIZATION: Invalidate cached template function results
  private invalidateBuildCaches(): void {
    this.cachedSubstatBreakdown = null;
    this.cachedMindscapeBonuses = null;
    this.cachedPassiveBonuses = null;
    this.cachedWEngineRefinementBonuses = null;
    this.cachedSetBonuses = null;
    this.cached4pcBonuses = null;
    // Depends on the selected build's discs and agent, so it has to clear
    // here as well as in clearScoreCaches() - this is the path that runs when
    // the selected build changes.
    this.prioritySubstatCache = null;
    this.substatOptionsCache.clear();
    this.lastBuildStateKey = '';
  }

  async unequipDisc(slot: DiscSlot, event: Event) {
    event.stopPropagation();
    if (!this.selectedBuild) return;

    try {
      await this.buildService.unequipDisc(this.selectedBuild.id, slot);
      this.clearScoreCaches(); // OPTIMIZATION: Invalidate caches
    } catch (error) {
      console.error('Error unequipping disc:', error);
    }
  }

  /**
   * Both bonus lists below feed *ngFor directly, so returning a new array on
   * every call makes Angular re-render the list each change detection pass.
   * Keyed on the same build-state string the other cached getters use, so they
   * invalidate together via invalidateBuildCaches().
   */
  private cachedSetBonuses: string[] | null = null;
  private cachedSetBonusesKey = '';
  private cached4pcBonuses: string[] | null = null;
  private cached4pcBonusesKey = '';

  getSetBonuses(): string[] {
    if (!this.selectedBuild) return [];

    const key = this.getBuildStateKey();
    if (this.cachedSetBonuses && this.cachedSetBonusesKey === key) {
      return this.cachedSetBonuses;
    }

    this.cachedSetBonuses = this.statCalculator.getSetBonuses(
      this.selectedBuild.equippedDiscs,
    );
    this.cachedSetBonusesKey = key;
    return this.cachedSetBonuses;
  }

  get4pcEffectBonuses(): string[] {
    if (!this.selectedBuild) return [];
    const agent = this.referenceAgentsById.get(this.selectedBuild!.agentId);
    if (!agent) return [];

    const key = this.getBuildStateKey();
    if (this.cached4pcBonuses && this.cached4pcBonusesKey === key) {
      return this.cached4pcBonuses;
    }

    this.cached4pcBonuses = this.statCalculator.get4pcEffectBonuses(
      this.selectedBuild.equippedDiscs,
      agent,
      this.selectedBuild.equippedWEngine || null,
      this.selectedBuild.mindscapeLevel || 0,
      this.selectedBuild.wEngineRefinement || 1,
    );
    this.cached4pcBonusesKey = key;
    return this.cached4pcBonuses;
  }

  // Disc picker methods

  /**
   * Updates the cached filtered disc sets based on current filter criteria
   * Called when filters change (debounced search terms)
   */
  private updateFilteredDiscSets(): void {
    // OPTIMIZED: Single-pass filtering instead of 3 separate filter() calls
    const searchLower = this.debouncedDiscSearch?.toLowerCase();
    const effectSearchLower = this.debouncedDiscEffectSearch?.toLowerCase();

    this.cachedFilteredDiscSets = this.referenceDiscSets.filter((s) => {
      // Filter by set name (exact match)
      if (this.discFilterSet && s.name !== this.discFilterSet) {
        return false;
      }

      // Filter by set name search term (debounced)
      if (searchLower && !s.name.toLowerCase().includes(searchLower)) {
        return false;
      }

      // Filter by effect search term (debounced)
      if (effectSearchLower) {
        const hasMatchingEffect = s.bonuses.some((bonus) =>
          bonus.description.toLowerCase().includes(effectSearchLower),
        );
        if (!hasMatchingEffect) {
          return false;
        }
      }

      return true;
    });
  }

  /**
   * Returns cached filtered disc sets (used in template)
   * This is fast because it just returns the pre-computed array
   */
  getFilteredDiscSets(): DiscSet[] {
    return this.cachedFilteredDiscSets;
  }

  /**
   * Updates the cached filtered discs based on current filter criteria
   * Called when filters change
   */
  private updateFilteredDiscs(): void {
    // OPTIMIZED: Single-pass filtering instead of 4 separate filter() calls
    // Pre-compute lowercase search term outside the loop
    const searchLower = this.debouncedDiscSearch?.toLowerCase();

    // OPTIMIZATION: Use DiscService indexed lookups to reduce search space
    let sourceDiscs: Disc[];

    // Start with the smallest possible set for maximum performance
    if (this.showOnlyUnequipped) {
      // Use pre-filtered unequipped list (O(1) lookup)
      sourceDiscs = this.discService.getUnequippedDiscs();
    } else if (this.selectedDiscSlot) {
      // Use slot index (O(1) lookup) - reduces from ~500 discs to ~80 discs
      sourceDiscs = this.discService.getDiscsBySlot(this.selectedDiscSlot);
    } else if (this.discFilterSet) {
      // Use set index (O(1) lookup) - reduces from ~500 discs to ~30 discs
      sourceDiscs = this.discService.getDiscsBySet(this.discFilterSet);
    } else {
      // No indexes apply, use full array
      sourceDiscs = this.allDiscs;
    }

    // Single-pass filter on remaining criteria
    this.cachedFilteredDiscs = sourceDiscs.filter((d) => {
      // Filter by selected slot (only if not already pre-filtered by index above)
      if (this.selectedDiscSlot && !this.showOnlyUnequipped && d.slot !== this.selectedDiscSlot) {
        return false;
      }

      // Filter by set (only if not already pre-filtered by index above)
      if (this.discFilterSet && !this.selectedDiscSlot && !this.showOnlyUnequipped && d.set !== this.discFilterSet) {
        return false;
      }

      // Filter by search term
      if (searchLower && !d.set.toLowerCase().includes(searchLower)) {
        return false;
      }

      // Filter unequipped only (only if not already pre-filtered by index above)
      if (this.showOnlyUnequipped && d.equippedBy) {
        return false;
      }

      return true;
    });
  }

  /**
   * Returns cached filtered discs (used in template)
   * This is fast because it just returns the pre-computed array
   */
  async equipDiscToBuild(disc: Disc) {
    if (
      !this.selectedBuild ||
      !this.selectedDiscSlot ||
      this.isProcessingDiscAction
    )
      return;

    this.isProcessingDiscAction = true;

    try {
      await this.buildService.equipDisc(this.selectedBuild.id, disc);
      this.clearScoreCaches(); // OPTIMIZATION: Invalidate caches
      this.closeDiscPicker();
    } catch (error) {
      console.error('Error equipping disc:', error);
      alert('Error equipping disc');
    } finally {
      this.isProcessingDiscAction = false;
    }
  }

  selectDiscSet(discSet: DiscSet) {
    if (this.isProcessingDiscAction) return;

    this.selectedDiscSetForCreation = discSet;
    this.showDiscPicker = false;

    // Check if we're coming from comparison modal
    if (this.compareCustomDisc && this.compareDiscSlot) {
      // Update the disc set in comparison modal and return to it
      this.compareCustomDisc.set = discSet.name;
      this.showCompareModal = true;
      this.cdr.markForCheck();
      return;
    }

    this.showDiscForm = true;

    // Only reset form if we're creating a brand new disc AND form is currently empty
    // Preserve data if user is switching sets or editing
    const isFormEmpty = !this.discFormData.mainStatType &&
                        !this.discFormData.mainStatValue &&
                        this.discFormData.subStats.every(s => !s.value || s.value === '');

    if (!this.isEditMode && isFormEmpty) {
      this.discFormData = {
        mainStatType: '',
        mainStatValue: '',
        subStats: [
          { type: '' as SubStatType, value: '' },
          { type: '' as SubStatType, value: '' },
          { type: '' as SubStatType, value: '' },
          { type: '' as SubStatType, value: '' },
        ],
      };
    }
    // If form has data, preserve it when changing sets
  }

  closeDiscForm() {
    this.showDiscForm = false;
    this.selectedDiscSetForCreation = null;
    this.isEditMode = false;
    this.editingDiscUid = null;
    this.discFormData = {
      mainStatType: '',
      mainStatValue: '',
      subStats: [
        { type: '' as SubStatType, value: '' },
        { type: '' as SubStatType, value: '' },
        { type: '' as SubStatType, value: '' },
        { type: '' as SubStatType, value: '' },
      ],
    };
    this.cdr.markForCheck();
  }

  /**
   * Opens comparison modal for a disc
   */
  openCompareModal(slot: DiscSlot, event?: Event) {
    if (event) {
      event.stopPropagation();
    }
    if (!this.selectedBuild) return;

    const equippedDisc = this.selectedBuild.equippedDiscs[slot];
    if (!equippedDisc) return;

    this.compareDiscSlot = slot;
    this.selectedDiscSlot = slot; // Set this so disc picker works
    // Initialize with empty values like the custom disc editor
    this.compareCustomDisc = {
      slot: slot,
      set: equippedDisc.set, // Keep same set for comparison context
      rarity: 'S',
      level: 15,
      mainStat: {
        type: this.getDefaultMainStatForSlot(slot),
        value: 0
      },
      subStats: [],
      lock: false,
    };
    this.showCompareModal = true;
    this.cdr.markForCheck();
  }

  /**
   * Closes comparison modal
   */
  closeCompareModal() {
    this.showCompareModal = false;
    this.compareDiscSlot = null;
    this.compareCustomDisc = null;
    this.cdr.markForCheck();
  }

  /**
   * Opens disc picker to change the disc set in comparison modal
   */
  openCompareDiscPicker() {
    // selectedDiscSlot is already set from openCompareModal.
    //
    // The compare modal stays open underneath rather than being torn down:
    // its content is hidden by the picker (see the template), which avoids
    // chaining this modal's exit animation into the picker's entry animation.
    // Keeping the flag set also means cancelling the picker returns here
    // instead of dropping the user back to the page.
    this.showDiscPicker = true;
    this.cdr.markForCheck();
  }

  /**
   * Replaces the current disc with the custom comparison disc
   */
  async replaceWithCustomDisc() {
    if (!this.selectedBuild || !this.compareDiscSlot || !this.compareCustomDisc) {
      return;
    }

    // Validate that custom disc has valid data
    if (!this.getCustomDiscScore()) {
      alert('Please fill in all disc stats before replacing');
      return;
    }

    if (this.isProcessingDiscAction) return;
    this.isProcessingDiscAction = true;

    try {
      // Get the current disc to unequip it first
      const currentDisc = this.selectedBuild.equippedDiscs[this.compareDiscSlot];

      // Determine main stat based on slot
      let mainStat: { type: MainStatType; value: number };
      if (
        this.compareDiscSlot === 'Drive1' ||
        this.compareDiscSlot === 'Drive2' ||
        this.compareDiscSlot === 'Drive3'
      ) {
        // Fixed main stats for slots 1-3
        mainStat = {
          type: this.getDefaultMainStatForSlot(this.compareDiscSlot),
          value: this.getMainStatValueForSlot(this.compareDiscSlot),
        };
      } else {
        // User-provided main stat for slots 4-6
        mainStat = this.compareCustomDisc.mainStat!;
      }

      // Create a new disc from the custom disc data
      const newDisc: Disc = {
        uid: `custom-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
        slot: this.compareCustomDisc.slot!,
        set: this.compareCustomDisc.set!,
        rarity: this.compareCustomDisc.rarity || 'S',
        level: this.compareCustomDisc.level || 15,
        mainStat: mainStat,
        subStats: this.compareCustomDisc.subStats!.filter(s => s.value > 0), // Filter out empty substats
        lock: false,
      };

      // Calculate rolls for substats
      newDisc.subStats = newDisc.subStats.map(subStat => ({
        ...subStat,
        rolls: calculateRollCount(subStat.type, subStat.value),
      }));

      // If there was a disc equipped, unequip it first (it will go back to inventory)
      if (currentDisc) {
        await this.discService.unequipDisc(currentDisc.uid);
      }

      // Create and equip the new disc
      await this.discService.addDisc(newDisc);
      await this.buildService.equipDisc(this.selectedBuild.id, newDisc);

      this.clearScoreCaches(); // Invalidate caches
      this.closeCompareModal();
      this.cdr.markForCheck(); // Trigger change detection to update UI
    } catch (error) {
      console.error('Error replacing disc:', error);
      alert('Error replacing disc. Please try again.');
    } finally {
      this.isProcessingDiscAction = false;
    }
  }

  /**
   * Handles main stat type change for comparison modal (Drive 4-6 only)
   */
  onCompareMainStatTypeChange(mainStatType: string): void {
    if (!this.compareCustomDisc || !this.compareDiscSlot) return;

    // Update the main stat type
    if (this.compareCustomDisc.mainStat) {
      this.compareCustomDisc.mainStat.type = mainStatType as MainStatType;
      this.compareCustomDisc.mainStat.value = 0;
    }

    // Exit if no main stat selected
    if (!mainStatType) {
      this.cdr.markForCheck();
      return;
    }

    // Only auto-fill for slots 4-6
    if (
      this.compareDiscSlot === 'Drive4' ||
      this.compareDiscSlot === 'Drive5' ||
      this.compareDiscSlot === 'Drive6'
    ) {
      const maxValues = DISC_MAIN_STAT_MAX[this.compareDiscSlot];
      if (maxValues && maxValues[mainStatType] !== undefined) {
        this.compareCustomDisc.mainStat!.value = maxValues[mainStatType];
      }
    }

    this.cdr.markForCheck();
  }

  /**
   * Updates custom disc for comparison
   */
  updateCompareCustomDisc(field: string, value: any) {
    if (!this.compareCustomDisc) return;

    if (field.startsWith('subStat')) {
      const index = parseInt(field.split('-')[1]);
      const subField = field.split('-')[2]; // 'type' or 'value'

      if (!this.compareCustomDisc.subStats) {
        this.compareCustomDisc.subStats = [];
      }

      while (this.compareCustomDisc.subStats.length <= index) {
        this.compareCustomDisc.subStats.push({ type: '' as SubStatType, value: 0 });
      }

      if (subField === 'type') {
        this.compareCustomDisc.subStats[index].type = value as SubStatType;
      } else if (subField === 'value') {
        this.compareCustomDisc.subStats[index].value = parseFloat(value) || 0;
      }
    } else if (field === 'mainStatValue') {
      if (this.compareCustomDisc.mainStat) {
        this.compareCustomDisc.mainStat.value = parseFloat(value) || 0;
      }
    } else if (field === 'mainStatType') {
      if (this.compareCustomDisc.mainStat) {
        this.compareCustomDisc.mainStat.type = value as MainStatType;
      }
    }

    this.cdr.markForCheck();
  }

  /**
   * Get available substat types for comparison modal at given index
   * Filters out main stat conflicts and already-selected substats
   */
  getAvailableCompareSubstatTypesForIndex(index: number): Array<{ value: SubStatType; label: string }> {
    if (!this.compareCustomDisc || !this.compareCustomDisc.mainStat) {
      return this.availableSubStatTypes;
    }

    // Use the main stat type directly without manipulation
    const mainStatBase = this.compareCustomDisc.mainStat.type;

    // Get already selected substats from OTHER positions (not current index)
    const selectedSubstats = (this.compareCustomDisc.subStats || [])
      .map((s, i) => i !== index ? s.type : null)
      .filter((t): t is SubStatType => t !== null);

    // Cached for the same reason as the disc form's version: this feeds a
    // <select>'s *ngFor and a new array identity per call rebuilds every
    // <option> on every change detection pass.
    const cacheKey = `compare|${mainStatBase}|${selectedSubstats.join(',')}`;
    const cached = this.substatOptionsCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    // Filter out main stat conflicts and already-selected substats
    const options = this.availableSubStatTypes.filter(stat =>
      !this.isMainStatConflict(stat.value, mainStatBase) &&
      !selectedSubstats.includes(stat.value)
    );

    if (this.substatOptionsCache.size > 64) {
      this.substatOptionsCache.clear();
    }
    this.substatOptionsCache.set(cacheKey, options);
    return options;
  }

  /**
   * Gets the score for the custom comparison disc
   */
  getCustomDiscScore() {
    if (!this.compareCustomDisc || !this.compareCustomDisc.mainStat) {
      return null;
    }

    // Get main stat value - for Drive 1-3, use fixed value
    let mainStatValue = this.compareCustomDisc.mainStat.value;
    if (this.compareDiscSlot === 'Drive1' || this.compareDiscSlot === 'Drive2' || this.compareDiscSlot === 'Drive3') {
      mainStatValue = this.getMainStatValueForSlot(this.compareDiscSlot);
    }

    // Check if main stat has a value
    if (!mainStatValue || mainStatValue === 0) {
      return null;
    }

    // Filter out empty substats (those with no value or value === 0)
    const validSubStats = (this.compareCustomDisc.subStats || []).filter(s => s && s.value && s.value > 0);

    // Need ALL 4 substats filled in before showing a rating
    if (validSubStats.length < 4) {
      return null;
    }

    // Create a temporary full disc object for scoring
    const tempDisc: Disc = {
      uid: 'temp-compare',
      slot: this.compareCustomDisc.slot!,
      set: this.compareCustomDisc.set!,
      rarity: this.compareCustomDisc.rarity || 'S',
      level: this.compareCustomDisc.level || 15,
      mainStat: {
        type: this.compareCustomDisc.mainStat.type,
        value: mainStatValue,
      },
      subStats: validSubStats,
      lock: false,
    };

    return this.getDiscScore(tempDisc);
  }

  /**
   * Opens disc picker to change set while preserving form data
   * Used when user wants to try a different disc set without losing entered stats
   */
  openDiscPickerWithoutClosingForm() {
    this.showDiscForm = false;
    this.showDiscPicker = true;
    // NOTE: We don't clear discFormData here - it gets preserved
    // When selectDiscSet() is called, it will check if form has data and preserve it
  }

  async createAndEquipDisc() {
    if (
      !this.selectedBuild ||
      !this.selectedDiscSlot ||
      !this.selectedDiscSetForCreation ||
      this.isProcessingDiscAction
    )
      return;

    this.isProcessingDiscAction = true;

    // For slots 1-3, use fixed values. For slots 4-6, use user input
    let mainStatType: MainStatType;
    let mainStatValue: number;

    if (
      this.selectedDiscSlot === 'Drive1' ||
      this.selectedDiscSlot === 'Drive2' ||
      this.selectedDiscSlot === 'Drive3'
    ) {
      // Fixed main stats for slots 1-3
      mainStatType = this.getDefaultMainStatForSlot(this.selectedDiscSlot);
      mainStatValue = this.getMainStatValueForSlot(this.selectedDiscSlot);
    } else {
      // User input for slots 4-6
      mainStatType = this.discFormData.mainStatType as MainStatType;
      // Convert string to number if needed
      mainStatValue =
        typeof this.discFormData.mainStatValue === 'string'
          ? parseFloat(this.discFormData.mainStatValue) || 0
          : this.discFormData.mainStatValue;
    }

    // Validate substats: Impact and Energy_Regen cannot be disc substats
    const invalidSubstats = this.discFormData.subStats.filter(
      (s) => s.type === 'Impact' || s.type === 'Energy_Regen',
    );
    if (invalidSubstats.length > 0) {
      alert(
        'Error: Impact and Energy_Regen can only be main stats (Drive 6), not substats.',
      );
      this.isProcessingDiscAction = false;
      return;
    }

    // A row with a value but no stat selected would save as { type: '', ... },
    // which no weight table knows about - it silently scores as a wasted stat.
    // Catch it here rather than persisting unusable data.
    const valuedWithoutType = this.discFormData.subStats.filter(
      (s) => !s.type && s.value !== '' && s.value !== null && s.value !== undefined,
    );
    if (valuedWithoutType.length > 0) {
      alert(
        `Error: ${valuedWithoutType.length} substat${valuedWithoutType.length > 1 ? 's have' : ' has'} ` +
        `a value but no stat selected. Pick a stat for each, or clear the value.`,
      );
      this.isProcessingDiscAction = false;
      return;
    }

    try {
      if (this.isEditMode && this.editingDiscUid) {
        // UPDATE MODE: Modify existing disc
        const updates: Partial<Disc> = {
          set: this.selectedDiscSetForCreation.name,
          mainStat: {
            type: mainStatType,
            value: mainStatValue,
          },
          // Drop the blank padding rows the form always renders - persisting
          // a { type: '' } substat corrupts scoring (it matches no weight and
          // is counted as a wasted stat).
          subStats: this.discFormData.subStats
            .filter((s) => !!s.type)
            .map((s) => {
              const value =
                typeof s.value === 'string' ? parseFloat(s.value) || 0 : s.value;
              return {
                type: s.type as SubStatType,
                value: value,
                rolls: calculateRollCount(s.type, value),
              };
            }),
        };

        // Update in inventory
        await this.discService.updateDisc(this.editingDiscUid, updates);

        // Get the updated disc from inventory
        const updatedDisc = this.discService.getDiscById(this.editingDiscUid);

        if (updatedDisc) {
          // Check if we're editing a disc in loadout creation mode
          if (this.showCreateEmptyForm && this.loadoutCreationSlot) {
            // Update the disc in the new loadout being created
            this.newLoadoutDiscs[this.loadoutCreationSlot] = updatedDisc;
            this.loadoutCreationSlot = null; // Clear the slot
          } else {
            // Normal mode: Update the build's equippedDiscs with the updated disc
            const currentDiscs = { ...this.selectedBuild.equippedDiscs };
            currentDiscs[this.selectedDiscSlot] = updatedDisc;
            await this.buildService.updateBuild(this.selectedBuild.id, {
              equippedDiscs: currentDiscs,
            });
          }
        }

        // OPTIMIZATION: Clear caches after updating disc stats
        this.clearScoreCaches();
      } else {
        // CREATE MODE: Create new disc
        const newDisc: Disc = {
          uid: `${Date.now()}-${Math.random()}`,
          slot: this.selectedDiscSlot,
          set: this.selectedDiscSetForCreation.name,
          rarity: 'S',
          level: 15,
          mainStat: {
            type: mainStatType,
            value: mainStatValue,
          },
          // Drop the blank padding rows the form always renders - persisting
          // a { type: '' } substat corrupts scoring (it matches no weight and
          // is counted as a wasted stat).
          subStats: this.discFormData.subStats
            .filter((s) => !!s.type)
            .map((s) => {
              const value =
                typeof s.value === 'string' ? parseFloat(s.value) || 0 : s.value;
              return {
                type: s.type as SubStatType,
                value: value,
                rolls: calculateRollCount(s.type, value),
              };
            }),
          lock: false,
        };

        // Add disc to inventory
        await this.discService.addDisc(newDisc);

        // Check if we're in loadout creation mode
        if (this.showCreateEmptyForm && this.loadoutCreationSlot) {
          // Add to the new loadout being created instead of equipping to build
          this.newLoadoutDiscs[this.loadoutCreationSlot] = newDisc;
          this.loadoutCreationSlot = null; // Clear the slot
        } else {
          // Normal mode: Equip it to the build
          await this.buildService.equipDisc(this.selectedBuild.id, newDisc);
        }

        // OPTIMIZATION: Clear caches after creating new disc
        this.clearScoreCaches();
      }

      this.closeDiscForm();
    } catch (error) {
      console.error('Error creating/updating disc:', error);
      alert(this.isEditMode ? 'Error updating disc' : 'Error creating disc');
    } finally {
      this.isProcessingDiscAction = false;
    }
  }

  getDefaultMainStatForSlot(slot: DiscSlot): MainStatType {
    // Discs 1-3 have fixed main stats, 4-6 are flexible
    const defaults: { [key in DiscSlot]: MainStatType } = {
      Drive1: 'HP',
      Drive2: 'ATK',
      Drive3: 'DEF',
      Drive4: 'ATK%',
      Drive5: 'Element_DMG',
      Drive6: 'ATK%',
    };
    return defaults[slot] || 'ATK%';
  }

  getMainStatValueForSlot(slot: DiscSlot): number {
    // Fixed values for slots 1-3 at level 15
    const fixedValues: { [key in DiscSlot]?: number } = {
      Drive1: 2200, // HP
      Drive2: 316, // ATK
      Drive3: 184, // DEF
    };
    return fixedValues[slot] || 0;
  }

  // Disc scoring methods
  getDiscScore(disc: Disc): { score: number; rating: DiscRating } | null {
    if (!this.selectedBuild) return null;

    // Wait for scoring service to load data before calculating
    if (!this.scoringService.areBreakpointsLoaded()) {
      return null;
    }

    // Get active upgrade plan if one is set
    const activePlan = this.selectedBuild.activeUpgradePlanId
      ? this.upgradePlanService.getPlanById(
          this.selectedBuild.activeUpgradePlanId,
        )
      : undefined;

    // Detect build type based on ALL equipped discs (not just this one)
    const allDiscs = Object.values(
      this.selectedBuild.equippedDiscs || {},
    ).filter((d) => d);
    const detectedBuildType =
      allDiscs.length > 0
        ? this.scoringService.resolveBuildType(
            allDiscs,
            this.selectedBuild.agentId,
            this.selectedBuild.preferredBuildType,
          )
        : undefined;

    // OPTIMIZATION: Cache key for memoization
    const cacheKey = `${disc.uid}-${this.selectedBuild.agentId}-${detectedBuildType || 'default'}-${activePlan?.id || 'none'}`;

    // Check cache first
    if (this.discScoreCache.has(cacheKey)) {
      return this.discScoreCache.get(cacheKey)!;
    }

    const result = this.scoringService.calculateDiscScore(
      disc,
      this.selectedBuild.agentId,
      detectedBuildType, // Use detected build type based on all 6 discs
      activePlan, // Pass upgrade plan to override default weights
    );

    const cachedResult = {
      score: result.score,
      rating: result.rating,
    };

    // Store in cache
    this.discScoreCache.set(cacheKey, cachedResult);

    return cachedResult;
  }

  getDiscRatingClass(rating: DiscRating): string {
    return `rating-${rating.grade.toLowerCase().replace(/\s+/g, '-')}`;
  }

  // Build scoring methods
  getBuildScore(): { score: number; rating: BuildRating } | null {
    if (!this.selectedBuild) return null;

    // Wait for scoring service to load data before calculating
    if (!this.scoringService.areBreakpointsLoaded()) {
      return null;
    }

    // Get equipped discs as array
    const equippedDiscsArray = Object.values(
      this.selectedBuild.equippedDiscs,
    ).filter((d) => d !== undefined);

    // Get agent info for damage estimation
    const agent = this.referenceAgentsById.get(this.selectedBuild!.agentId);

    // Get active upgrade plan if one is set
    const activePlan = this.selectedBuild.activeUpgradePlanId
      ? this.upgradePlanService.getPlanById(
          this.selectedBuild.activeUpgradePlanId,
        )
      : undefined;

    // OPTIMIZATION: Cache key based on build state
    const discUids = equippedDiscsArray.map(d => d.uid).sort().join('|');
    const cacheKey = `${this.selectedBuild.id}-${discUids}-${this.selectedBuild.equippedWEngine || 'none'}-${this.selectedBuild.wEngineRefinement || 1}-${this.selectedBuild.mindscapeLevel || 0}-${activePlan?.id || 'none'}`;

    // Check cache first
    if (this.buildScoreCache.has(cacheKey)) {
      return this.buildScoreCache.get(cacheKey)!;
    }

    // Use composite scoring which accounts for disc quality, W-Engine, Mindscape, set bonuses, and damage estimation
    const result = this.scoringService.calculateCompositeBuildScore(
      this.selectedBuild.agentId,
      this.selectedBuild.calculatedStats,
      equippedDiscsArray,
      this.selectedBuild.equippedWEngine || undefined,
      this.selectedBuild.wEngineRefinement || 1,
      this.selectedBuild.mindscapeLevel || 0,
      agent?.name,
      agent?.specialty,
      agent?.element,
      60, // Default level 60, can be updated later
      // Agent passives (DEF Shred, LacerationBonus, ...) feed damage estimation.
      // Passing them through keeps the rating consistent with the stat panel,
      // which already applies these buffs via StatCalculatorService.
      agent?.scoring,
      undefined, // wengineScoring - W-Engine model carries no scoring data yet
      activePlan, // Pass upgrade plan to override default weights and breakpoints
      this.selectedBuild.preferredBuildType,
    );

    const cachedResult = {
      score: result.score,
      rating: result.rating,
    };

    // Store in cache
    this.buildScoreCache.set(cacheKey, cachedResult);

    return cachedResult;
  }

  getBuildRatingClass(rating: BuildRating): string {
    return `rating-${rating.grade.toLowerCase().replace(/\s+/g, '-')}`;
  }

  // Cached feedback to avoid recalculating on every change detection
  private cachedFeedback: FeedbackItem[] | null = null;
  private lastFeedbackBuildHash: string | null = null;

  // Generate a simple hash of build state to detect changes
  private getBuildHash(): string {
    if (!this.selectedBuild) return '';
    const discCount = Object.values(this.selectedBuild.equippedDiscs).filter(
      (d) => d,
    ).length;
    const wEngineId = this.selectedBuild.equippedWEngine?.id || 'none';
    const stats = this.selectedBuild.calculatedStats;

    // Include disc UIDs to detect disc changes (even if stats are same)
    const discUids = Object.values(this.selectedBuild.equippedDiscs)
      .filter((d) => d)
      .map((d) => d.uid)
      .sort()
      .join(',');

    // Include active upgrade plan ID
    const planId = this.selectedBuild.activeUpgradePlanId || 'none';

    // Include detected build type (CRIT vs Anomaly) since feedback differs by build type
    const allDiscs = Object.values(
      this.selectedBuild.equippedDiscs || {},
    ).filter((d) => d);
    const detectedBuildType =
      allDiscs.length > 0
        ? this.scoringService.resolveBuildType(
            allDiscs,
            this.selectedBuild.agentId,
            this.selectedBuild.preferredBuildType,
          )
        : 'unknown';

    return `${this.selectedBuild.id}-${discCount}-${wEngineId}-${stats.atk}-${stats.critRate}-${stats.critDmg}-${discUids}-${planId}-${detectedBuildType}`;
  }

  getBuildFeedback(): FeedbackItem[] {
    if (!this.selectedBuild) return [];

    // Wait for scoring service to load data
    if (!this.scoringService.areBreakpointsLoaded()) {
      return [];
    }

    // Return cached result if build state hasn't changed
    const currentHash = this.getBuildHash();
    if (this.cachedFeedback && this.lastFeedbackBuildHash === currentHash) {
      return this.cachedFeedback;
    }

    // Get active upgrade plan if one is set
    const activePlan = this.selectedBuild.activeUpgradePlanId
      ? this.upgradePlanService.getPlanById(
          this.selectedBuild.activeUpgradePlanId,
        )
      : undefined;

    this.cachedFeedback = this.scoringService.generateBuildFeedback(
      this.selectedBuild.agentId,
      this.selectedBuild.calculatedStats,
      this.selectedBuild.equippedDiscs,
      !!this.selectedBuild.equippedWEngine,
      this.isWEngineSpecialtyMatch(),
      activePlan,
      this.selectedBuild.preferredBuildType,
      this.referenceAgentsById.get(this.selectedBuild!.agentId)
        ?.specialty,
    );
    this.lastFeedbackBuildHash = currentHash;

    return this.cachedFeedback;
  }

  // Clear feedback cache when build changes
  clearFeedbackCache(): void {
    this.cachedFeedback = null;
    this.lastFeedbackBuildHash = null;
  }

  // Input validation and formatting methods
  /**
   * Get the base stat type from the main stat
   * Handles both fixed slots (1-3) and variable slots (4-6)
   * Returns the base type without % suffix for comparison with substats
   */
  getMainStatBaseType(): string | null {
    let mainStatType: MainStatType;

    // For Drive 1-3, use fixed main stat
    if (
      this.selectedDiscSlot === 'Drive1' ||
      this.selectedDiscSlot === 'Drive2' ||
      this.selectedDiscSlot === 'Drive3'
    ) {
      mainStatType = this.getDefaultMainStatForSlot(this.selectedDiscSlot);
    } else {
      // For Drive 4-6, use selected main stat from form
      if (!this.discFormData.mainStatType) {
        return null; // No main stat selected yet
      }
      mainStatType = this.discFormData.mainStatType as MainStatType;
    }

    return mainStatType;
  }

  /**
   * Check if a substat type conflicts with the main stat type
   * Handles percent vs flat distinction:
   * - ATK% main conflicts with ATK% sub (YES)
   * - ATK% main conflicts with ATK flat sub (NO)
   * - HP main conflicts with HP sub (YES)
   * - HP main conflicts with HP% sub (NO)
   */
  isMainStatConflict(substatType: SubStatType, mainStatBase: string | null): boolean {
    if (!mainStatBase) {
      return false; // No main stat selected, no conflict
    }

    // Direct match - always a conflict
    if (mainStatBase === substatType) {
      return true;
    }

    // No conflict if they're different stats entirely
    return false;
  }

  /**
   * Get available substat types for a specific substat dropdown index
   * Filters out:
   * 1. The main stat (if it matches exactly)
   * 2. Substats already selected in other dropdown positions
   */
  /**
   * Substat option lists for the disc form, cached by the state they depend on.
   *
   * This is bound directly to a <select>'s *ngFor, so it is called for every
   * substat row on every change detection pass. Returning a freshly filtered
   * array each time gives Angular a new identity to diff, which defeats
   * trackBy and rebuilds every <option> element - the reason the substat
   * dropdowns feel sluggish. The options only change when the main stat or the
   * other rows' selections change, so the result is keyed on exactly that.
   */
  private substatOptionsCache = new Map<string, Array<{ value: SubStatType; label: string }>>();

  getAvailableSubstatTypesForIndex(index: number): Array<{ value: SubStatType; label: string }> {
    const mainStatBase = this.getMainStatBaseType();

    // Get already selected substats from OTHER positions (not current index)
    const selectedSubstats = this.discFormData.subStats
      .map((s, i) => i !== index ? s.type : null)
      .filter((t): t is SubStatType => t !== null);

    const cacheKey = `${mainStatBase}|${selectedSubstats.join(',')}`;
    const cached = this.substatOptionsCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    // Filter out main stat conflicts and already-selected substats
    const options = this.availableSubStatTypes.filter(stat =>
      !this.isMainStatConflict(stat.value, mainStatBase) &&
      !selectedSubstats.includes(stat.value)
    );

    // Bounded: the key space is small (main stat x selected combinations), but
    // clear rather than grow without limit across a long editing session.
    if (this.substatOptionsCache.size > 64) {
      this.substatOptionsCache.clear();
    }
    this.substatOptionsCache.set(cacheKey, options);
    return options;
  }

  /**
   * Check if a disc has validation errors (for existing discs)
   */
  hasDiscValidationErrors(disc: Disc): boolean {
    return hasValidationErrors(disc);
  }

  /**
   * Get validation error messages for a disc
   */
  getDiscValidationErrors(disc: Disc): string[] {
    return getDiscValidationErrors(disc);
  }

  /**
   * Get formatted validation error tooltip for a disc
   */
  getDiscValidationTooltip(disc: Disc): string {
    const errors = getDiscValidationErrors(disc);
    if (errors.length === 0) {
      return '';
    }
    return `Validation errors:\n${errors.map(e => `• ${e}`).join('\n')}`;
  }

  // Check if a substat type is a priority stat for the selected build's agent
  // Now uses build-aware weights that adapt based on detected build type (CRIT vs Anomaly)
  /**
   * Priority substats for the selected build, cached per change.
   *
   * Computing this walks the equipped discs, re-detects the build type and
   * fetches the weight table - and the template asks the question once per
   * substat row, so the whole chain used to run several times on every change
   * detection pass. The answer only moves when the build does, and
   * clearScoreCaches() already runs at exactly those points.
   */
  private prioritySubstatCache: Set<string> | null = null;

  private getPrioritySubstats(): Set<string> {
    if (this.prioritySubstatCache) {
      return this.prioritySubstatCache;
    }

    const priority = new Set<string>();
    this.prioritySubstatCache = priority;

    if (!this.selectedBuild || !this.scoringService.areBreakpointsLoaded()) {
      return priority;
    }

    // Get all equipped discs for build detection
    const equippedDiscs: Disc[] = [];
    if (this.selectedBuild.equippedDiscs) {
      Object.values(this.selectedBuild.equippedDiscs).forEach((disc) => {
        if (disc) equippedDiscs.push(disc);
      });
    }

    // Detect build type (CRIT, Anomaly, or Support) based on equipped discs
    const detectedBuildType =
      equippedDiscs.length > 0
        ? this.scoringService.resolveBuildType(
            equippedDiscs,
            this.selectedBuild.agentId,
            this.selectedBuild.preferredBuildType,
          )
        : 'CRIT';

    // Get build-aware stat weights
    const buildWeights = this.scoringService.getBuildStatWeights(
      this.selectedBuild.agentId,
      detectedBuildType,
    );

    if (Object.keys(buildWeights).length > 0) {
      // Valued in the detected build (weight >= 1.0)
      Object.keys(buildWeights).forEach((stat) => {
        if ((buildWeights[stat] || 0) >= 1.0) {
          priority.add(stat);
        }
      });
    } else {
      // Fallback to priorityStats array if no stat weights available (legacy agents)
      const breakpoints = this.scoringService.getAgentBreakpoints(
        this.selectedBuild.agentId,
      );
      if (breakpoints?.priorityStats && Array.isArray(breakpoints.priorityStats)) {
        breakpoints.priorityStats.forEach((stat) => priority.add(stat));
      }
    }

    return priority;
  }

  isPrioritySubstat(substatType: SubStatType): boolean {
    if (!this.selectedBuild || !this.scoringService.areBreakpointsLoaded()) {
      return false;
    }

    // Special case: Miyabi (1091) - always treat Anomaly_Proficiency as priority
    if (this.selectedBuild.agentId === '1091' && substatType === 'Anomaly_Proficiency') {
      return true;
    }

    return this.getPrioritySubstats().has(substatType);
  }


  // Auto-fill main stat value when user selects a main stat type for slots 4-6
  onMainStatTypeChange(): void {
    // Clear value first
    this.discFormData.mainStatValue = 0;

    // Exit if no slot or no main stat selected
    if (!this.selectedDiscSlot || !this.discFormData.mainStatType) {
      return;
    }

    // Only auto-fill for slots 4-6
    if (
      this.selectedDiscSlot === 'Drive4' ||
      this.selectedDiscSlot === 'Drive5' ||
      this.selectedDiscSlot === 'Drive6'
    ) {
      const maxValues = DISC_MAIN_STAT_MAX[this.selectedDiscSlot];
      if (
        maxValues &&
        maxValues[this.discFormData.mainStatType] !== undefined
      ) {
        this.discFormData.mainStatValue =
          maxValues[this.discFormData.mainStatType];
      }
    }
  }

  // Get available main stat options for the current disc slot
  getMainStatOptionsForSlot(): string[] {
    if (!this.selectedDiscSlot) return [];
    return MAIN_STAT_BY_SLOT[this.selectedDiscSlot] || [];
  }

  validateAndFormatSubStat(index: number): void {
    const subStat = this.discFormData.subStats[index];
    if (!subStat) return;

    const value = subStat.value;
    if (typeof value === 'string') {
      // Remove any non-numeric characters except decimal point and negative sign
      const cleaned = value.replace(/[^\d.-]/g, '');
      const parsed = parseFloat(cleaned);

      if (isNaN(parsed)) {
        subStat.value = 0;
      } else {
        // Round to 1 decimal place
        subStat.value = Math.round(parsed * 10) / 10;
      }
    }
  }

  // Image preloading methods
  private preloadAgentImages(agents: Agent[]): void {
    if (!agents || agents.length === 0) {
      return; // Don't preload if no agents yet
    }

    const imageUrls = agents
      .map((agent) => agent.icon)
      .filter((icon) => icon) as string[];

    this.imagePreloader.preloadImages(imageUrls);
  }

  private preloadWEngineImages(wEngines: WEngine[]): void {
    if (!wEngines || wEngines.length === 0) {
      return; // Don't preload if no W-Engines yet
    }

    // Preload static W-Engine icons only
    // Note: MP4 videos are NOT preloaded because:
    // 1. Image preloader doesn't support video formats (causes console warnings)
    // 2. Videos use lazy loading which is more efficient
    // 3. Videos load on-demand when displayed
    const staticImageUrls = wEngines
      .map((engine) => engine.icon)
      .filter((icon) => icon) as string[];

    this.imagePreloader.preloadImages(staticImageUrls);
  }

  private preloadDiscSetImages(discSets: DiscSet[]): void {
    if (!discSets || discSets.length === 0) {
      return; // Don't preload if no disc sets yet
    }

    const imageUrls = discSets
      .map((discSet) => discSet.icon)
      .filter((icon) => icon) as string[];

    this.imagePreloader.preloadImages(imageUrls);
  }

  // Text formatting helpers for consistent UI display
  formatStatType(statType: string): string {
    if (!statType) return '';

    // Replace underscores with spaces
    let formatted = statType.replace(/_/g, ' ');

    return formatted;
  }

  // Format W-Engine stat type with normalization (removes trailing %)
  formatWEngineStatType(statType: string): string {
    if (!statType) return '';

    // Replace underscores with spaces
    let formatted = statType.replace(/_/g, ' ');

    // Remove trailing % since values already include the % symbol
    formatted = formatted.replace(/%$/, '');

    return formatted;
  }

  formatDiscSlot(slot: DiscSlot): string {
    // Convert "Drive1" to "Drive 1", "Drive2" to "Drive 2", etc.
    return slot.replace(/(\D+)(\d+)/, '$1 $2');
  }

  // Debounced search handlers
  onDiscSearchChange(searchTerm: string) {
    this.discSearchSubject$.next(searchTerm);
  }

  onDiscEffectSearchChange(searchTerm: string) {
    this.discEffectSearchSubject$.next(searchTerm);
  }

  onWEngineSearchChange(searchTerm: string) {
    this.wengineSearchSubject$.next(searchTerm);
  }

  // Confirmation dialog methods
  showConfirmation(
    title: string,
    message: string,
    onConfirm: () => void,
    confirmText = 'Confirm',
    cancelText = 'Cancel',
    // Optional: callers awaiting a decision need to hear about dismissal too,
    // otherwise cancelling (or pressing Esc) leaves them waiting forever.
    onCancel?: () => void,
  ) {
    this.confirmDialogData = {
      title,
      message,
      confirmText,
      cancelText,
      onConfirm,
      onCancel,
    };
    this.showConfirmDialog = true;
    this.cdr.markForCheck();
  }

  /**
   * In-app replacement for alert().
   *
   * Used for messages the user must acknowledge but which carry no choice -
   * import summaries, failure explanations. A toast is wrong for these: they
   * run to several lines and auto-dismissing them loses information the user
   * needs to act on.
   */
  showInfo(title: string, message: string, dismissText = 'OK') {
    this.infoDialogData = { title, message, dismissText };
    this.showInfoDialog = true;
    this.cdr.markForCheck();
  }

  closeInfoDialog() {
    this.showInfoDialog = false;
    this.cdr.markForCheck();
  }

  confirmAction() {
    const { onConfirm } = this.confirmDialogData;
    // Clear the cancel handler first: closeConfirmDialog() runs on every exit
    // path, and must not also report a cancellation for a confirmed action.
    this.confirmDialogData.onCancel = undefined;
    onConfirm();
    this.closeConfirmDialog();
  }

  closeConfirmDialog() {
    // Fires for the X button, the cancel button and the Esc shortcut.
    const { onCancel } = this.confirmDialogData;
    this.confirmDialogData.onCancel = undefined;
    this.showConfirmDialog = false;
    onCancel?.();
    this.cdr.markForCheck();
  }

  // Keyboard shortcuts handler
  @HostListener('window:keydown', ['$event'])
  handleKeyboardEvent(event: KeyboardEvent) {
    // Esc key - close any open modal
    if (event.key === 'Escape') {
      if (this.showConfirmDialog) {
        this.closeConfirmDialog();
        event.preventDefault();
      } else if (this.showAddAgentModal) {
        this.closeAddAgentModal();
        event.preventDefault();
      } else if (this.showCompareModal) {
        this.closeCompareModal();
        event.preventDefault();
      } else if (this.showDiscPicker) {
        this.closeDiscPicker();
        event.preventDefault();
      } else if (this.showDiscForm) {
        this.closeDiscForm();
        event.preventDefault();
      } else if (this.showWEnginePicker) {
        this.showWEnginePicker = false;
        event.preventDefault();
      }
    }

    // Enter key - confirm action in modals
    if (event.key === 'Enter' && !event.shiftKey) {
      if (this.showConfirmDialog) {
        this.confirmAction();
        event.preventDefault();
      } else if (this.showAddAgentModal && this.selectedAgentForAdd) {
        this.addAgentBuild();
        event.preventDefault();
      } else if (this.showDiscForm) {
        this.createAndEquipDisc();
        event.preventDefault();
      }
    }
  }

  // TrackBy functions for performance optimization
  trackByBuildId(_index: number, build: AgentBuild): string {
    return build.id;
  }

  trackByMindscapeLevel(_index: number, level: number): number {
    return level;
  }

  trackByAgentId(_index: number, agent: Agent): string {
    return agent.id;
  }

  trackByWEngineId(_index: number, wEngine: WEngine): string {
    return wEngine.id;
  }

  trackByDiscSlot(_index: number, slot: DiscSlot): string {
    return slot;
  }

  trackByDiscSetName(_index: number, discSet: DiscSet): string {
    return discSet.name;
  }

  trackBySubStatIndex(index: number, _subStat: unknown): number {
    return index;
  }

  trackByBonusIndex(index: number, _bonus: unknown): number {
    return index;
  }

  /**
   * TrackBy function for loadouts list - prevents unnecessary DOM recreation
   */
  trackByLoadoutId(_index: number, loadout: DiscLoadout): string {
    return loadout.id;
  }

  trackByFeedbackIndex(index: number, _item: FeedbackItem): number {
    return index;
  }

  trackByUid(_index: number, item: { uid: string }): string {
    return item.uid;
  }

  trackByPlanId(_index: number, plan: UpgradePlan): string {
    return plan.id;
  }

  /**
   * For lists of plain strings (stat types, build types, slot names). The value
   * is its own identity, so the row survives as long as the option does.
   */
  trackByValue(_index: number, value: string): string {
    return value;
  }

  trackByIndex(index: number, _item: unknown): number {
    return index;
  }

  trackByPresetColor(_index: number, preset: { color: string }): string {
    return preset.color;
  }

  /** For `{ value, label }` option lists; the value is the stable identity. */
  trackByOptionValue(_index: number, option: { value: string }): string {
    return option.value;
  }

  // =====================================
  // Share Build as Image
  // =====================================

  /**
   * Resolve the canvas share service on first use.
   *
   * The implementation is ~1,700 lines and only reachable from the share
   * modal, so it is fetched as a separate chunk rather than carried in the
   * initial download. Cached after the first call; concurrent callers share
   * one in-flight import.
   */
  private canvasShareServicePromise?: Promise<CanvasShareImageService>;

  private loadCanvasShareService(): Promise<CanvasShareImageService> {
    if (!this.canvasShareServicePromise) {
      this.canvasShareServicePromise = import(
        '../../services/canvas-share-image.service'
      ).then(m => this.injector.get(m.CanvasShareImageService));
    }
    return this.canvasShareServicePromise;
  }

  /**
   * Resolve the Enka import stack on first use, for the same reason as the
   * canvas service: it is only reachable from the import modal. Both services
   * load together because every import flow needs the pair.
   */
  private enkaServicesPromise?: Promise<{
    api: EnkaApiService;
    importer: EnkaImportService;
  }>;

  private loadEnkaServices(): Promise<{
    api: EnkaApiService;
    importer: EnkaImportService;
  }> {
    if (!this.enkaServicesPromise) {
      this.enkaServicesPromise = Promise.all([
        import('../../services/enka-api.service'),
        import('../../services/enka-import.service'),
      ]).then(([apiModule, importModule]) => ({
        api: this.injector.get(apiModule.EnkaApiService),
        importer: this.injector.get(importModule.EnkaImportService),
      }));
    }
    return this.enkaServicesPromise;
  }

  async shareAsImage() {
    if (!this.selectedBuild) return;
    this.showShareModal = true;

    // Start fetching the shared icons/backgrounds now rather than at app start.
    // No await - generateShareImage() prefetches what it needs anyway, this just
    // gives those requests a head start while the modal renders.
    void this.loadCanvasShareService().then(service => service.warmImageCache());

    // Load agent-specific customizations
    this.loadCustomizations();

    this.cdr.markForCheck();

    // Wait for modal and canvas to be rendered
    setTimeout(() => this.generateShareImage(), 100);
  }

  closeShareModal() {
    this.showShareModal = false;
    // Don't clear custom images - they persist until user explicitly resets them
    this.cdr.markForCheck();
  }

  private isShareOptionUpdating = false;

  onShareOptionChange() {
    if (this.isShareOptionUpdating) return;
    this.isShareOptionUpdating = true;

    // Show loading state immediately
    this.isGeneratingShareImage = true;
    this.cdr.markForCheck();

    // Add a small delay to allow the change detection cycle to complete
    setTimeout(() => {
      this.generateShareImage();
      setTimeout(() => this.isShareOptionUpdating = false, 100);
    }, 50);
  }

  isGeneratingShareImage = false;
  showBuildRating = true;
  showDiscRatings = true;
  customAgentImageUrl: string | null = null;
  customBackgroundImageUrl: string | null = null;
  customBarImageUrl: string | null = null;
  agentImageArtist: string = '';
  backgroundImageArtist: string = '';
  barImageArtist: string = '';
  accentColor: string = '#f4b942'; // Default gold
  customizationOptionsExpanded = window.innerWidth > 768; // Collapsed on mobile by default
  hexInputValue: string = '#f4b942'; // Separate value for hex input to prevent loops

  presetColors = [
    { name: 'Gold', color: '#f4b942' },
    { name: 'Red', color: '#ff4444' },
    { name: 'Blue', color: '#4d96ff' },
    { name: 'Purple', color: '#9c00de' },
    { name: 'Green', color: '#6bcf7f' },
    { name: 'Orange', color: '#ff8c42' },
    { name: 'Cyan', color: '#00d9ff' },
    { name: 'White', color: '#ffffff' },
  ];

async generateShareImage() {
  if (!this.selectedBuild || !this.shareCanvasRef)
    return;

  this.isGeneratingShareImage = true;
  this.cdr.markForCheck(); // Force change detection

  try {
    // Get agent data
    const agent = this.referenceAgentsById.get(this.selectedBuild!.agentId);
    if (!agent) {
      console.error('Agent not found');
      alert('Error: Agent data not found');
      return;
    }

    // Collect disc scores
    const discScores = new Map<string, { score: number; rating: any }>();
    Object.values(this.selectedBuild.equippedDiscs).forEach((disc) => {
      if (disc) {
        const score = this.getDiscScore(disc);
        if (score) {
          discScores.set(disc.uid, score);
        }
      }
    });

    // Get priority stats for highlighting (stats with weight >= 1.0)
    // Use the same logic as isPrioritySubstat() to ensure consistency

    // Detect build type from equipped discs
    const equippedDiscsList: Disc[] = [];
    Object.values(this.selectedBuild.equippedDiscs).forEach((disc) => {
      if (disc) equippedDiscsList.push(disc);
    });

    const detectedBuildType = equippedDiscsList.length > 0
      ? this.scoringService.resolveBuildType(equippedDiscsList, this.selectedBuild.agentId, this.selectedBuild.preferredBuildType)
      : 'CRIT';

    const buildWeights = this.scoringService.getBuildStatWeights(
      this.selectedBuild.agentId,
      detectedBuildType,
    );

    // Build list of priority stats (weight >= 1.0)
    const priorityStats = Object.keys(buildWeights)
      .filter(stat => buildWeights[stat] >= 1.0);

    // Special case: Miyabi (1091) - always include Anomaly_Proficiency as priority
    if (this.selectedBuild.agentId === '1091' && !priorityStats.includes('Anomaly_Proficiency')) {
      priorityStats.push('Anomaly_Proficiency');
    }

    // Prepare data for Canvas renderer
    const shareData: ShareImageData = {
      build: this.selectedBuild,
      agent: agent,
      buildScore: this.getBuildScore(),
      discScores: discScores,
      mainStats: this.getMainStats(),
      wEngineStats: this.getWEngineStats(),
      discSets: this.referenceDiscSets,
      substatBreakdown: this.getSubstatBreakdown(),
      priorityStats: priorityStats,
      totalEffectiveSubstats: this.getTotalEffectiveSubstats(),
      showBuildRating: this.showBuildRating && !this.inGameStatsMode,
      showDiscRatings: this.showDiscRatings,
      customAgentImageUrl: this.customAgentImageUrl || undefined,
      customBackgroundImageUrl: this.customBackgroundImageUrl || undefined,
      customBarImageUrl: this.customBarImageUrl || undefined,
      agentImageArtist: this.agentImageArtist || undefined,
      backgroundImageArtist: this.backgroundImageArtist || undefined,
      barImageArtist: this.barImageArtist || undefined,
      accentColor: this.accentColor,
    };

    // Generate image using Canvas service
    const canvasShareImageService = await this.loadCanvasShareService();
    const blob = await canvasShareImageService.generateShareImage(shareData);

    // Display the image on canvas
    const displayCanvas = this.shareCanvasRef.nativeElement;
    const img = new Image();
    img.onload = () => {
      displayCanvas.width = img.width;
      displayCanvas.height = img.height;
      const ctx = displayCanvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(img, 0, 0);
      }
      URL.revokeObjectURL(img.src);
      this.isGeneratingShareImage = false;
      this.cdr.markForCheck();
    };
    img.onerror = (err) => {
      console.error('Failed to load generated image:', err);
      alert('Error loading generated image');
      this.isGeneratingShareImage = false;
      this.cdr.markForCheck();
    };
    img.src = URL.createObjectURL(blob);

  } catch (error) {
    console.error('Error generating share image:', error);
    alert('Error generating share image. Check console for details.');
    this.isGeneratingShareImage = false;
    this.cdr.markForCheck();
  }
}


  downloadShareImage() {
    if (!this.selectedBuild || !this.shareCanvasRef) return;

    const canvas = this.shareCanvasRef.nativeElement;
    const agent = this.referenceAgentsById.get(this.selectedBuild!.agentId);

    const timestamp = new Date()
      .toISOString()
      .replace(/[:.]/g, '-') // remove illegal filename chars
      .replace('T', '_')
      .slice(0, 19); // YYYY-MM-DD_HH-mm-ss

    canvas.toBlob((blob) => {
      if (blob) {
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.download = `${agent?.name || 'build'}-${this.selectedBuild!.name}-${timestamp}.png`;
        link.href = url;
        link.click();
        URL.revokeObjectURL(url);
      }
    });
  }

  // Helper method to compress/resize images before storing
  private async compressImage(file: File, maxWidth: number, maxHeight: number): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();

      reader.onload = (e: ProgressEvent<FileReader>) => {
        const img = new Image();

        img.onload = () => {
          // Calculate new dimensions while maintaining aspect ratio
          let width = img.width;
          let height = img.height;

          if (width > maxWidth || height > maxHeight) {
            const aspectRatio = width / height;

            if (width > height) {
              width = maxWidth;
              height = width / aspectRatio;
            } else {
              height = maxHeight;
              width = height * aspectRatio;
            }
          }

          // Create canvas and draw resized image
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');

          if (ctx) {
            ctx.drawImage(img, 0, 0, width, height);

            // Convert to PNG (lossless)
            const compressedDataUrl = canvas.toDataURL('image/png');
            resolve(compressedDataUrl);
          } else {
            reject(new Error('Failed to get canvas context'));
          }
        };

        img.onerror = () => reject(new Error('Failed to load image'));
        img.src = e.target?.result as string;
      };

      reader.onerror = () => reject(new Error('Failed to read file'));
      reader.readAsDataURL(file);
    });
  }

  // Custom image upload handlers
  async onCustomAgentImageSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files[0]) {
      const file = input.files[0];

      try {
        // Compress to max 800x1200 (portrait orientation for character)
        const compressedImage = await this.compressImage(file, 800, 1200);
        this.customAgentImageUrl = compressedImage;
        this.saveCustomizations(); // Persist to localStorage
        this.onShareOptionChange();
      } catch (error) {
        console.error('Failed to compress agent image:', error);
        alert('Failed to process image. Please try a different file.');
      }
    }
  }

  async onCustomBackgroundImageSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files[0]) {
      const file = input.files[0];

      try {
        // Compress to max 1920x1080 (landscape for background)
        const compressedImage = await this.compressImage(file, 1920, 1080);
        this.customBackgroundImageUrl = compressedImage;
        this.saveCustomizations(); // Persist to localStorage
        this.onShareOptionChange();
      } catch (error) {
        console.error('Failed to compress background image:', error);
        alert('Failed to process image. Please try a different file.');
      }
    }
  }

  async onCustomBarImageSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files[0]) {
      const file = input.files[0];

      try {
        // Compress to max 1000x1500 (portrait for diagonal bar)
        const compressedImage = await this.compressImage(file, 1000, 1500);
        this.customBarImageUrl = compressedImage;
        this.saveCustomizations(); // Persist to localStorage
        this.onShareOptionChange();
      } catch (error) {
        console.error('Failed to compress bar image:', error);
        alert('Failed to process image. Please try a different file.');
      }
    }
  }

  clearCustomAgentImage() {
    this.customAgentImageUrl = null;
    this.agentImageArtist = '';
    this.saveCustomizations(); // Update IndexedDB
    // Regenerate the image without the custom image
    this.onShareOptionChange();
  }

  clearCustomBackgroundImage() {
    this.customBackgroundImageUrl = null;
    this.backgroundImageArtist = '';
    this.saveCustomizations(); // Update IndexedDB
    // Regenerate the image without the custom image
    this.onShareOptionChange();
  }

  clearCustomBarImage() {
    this.customBarImageUrl = null;
    this.barImageArtist = '';
    this.saveCustomizations(); // Update IndexedDB
    // Regenerate the image without the custom image
    this.onShareOptionChange();
  }

  private isColorUpdating = false;

  // Accent color selection methods
  selectAccentColor(color: string) {
    if (this.isColorUpdating) return;
    this.isColorUpdating = true;

    this.accentColor = color;
    this.hexInputValue = color; // Sync hex input
    this.saveCustomizations();
    this.onShareOptionChange(); // Regenerate preview

    setTimeout(() => this.isColorUpdating = false, 100);
  }

  onCustomColorSelected() {
    if (this.isColorUpdating) return;
    this.isColorUpdating = true;

    this.hexInputValue = this.accentColor; // Sync hex input
    this.saveCustomizations();
    this.onShareOptionChange(); // Regenerate preview

    setTimeout(() => this.isColorUpdating = false, 100);
  }

  isCustomColor(): boolean {
    return !this.presetColors.some(p => p.color === this.accentColor);
  }

  onHexInputChange(value: string) {
    if (!value || this.isColorUpdating) return;

    let formattedValue = value.trim();

    // Auto-add # if user doesn't include it
    if (formattedValue && !formattedValue.startsWith('#')) {
      formattedValue = '#' + formattedValue;
      this.hexInputValue = formattedValue;
    }

    // Convert to uppercase for consistency
    formattedValue = formattedValue.toUpperCase();
    if (formattedValue !== value) {
      this.hexInputValue = formattedValue;
    }

    // Only update accent color if it's a valid hex format
    if (this.isValidHexFormat(formattedValue)) {
      this.accentColor = formattedValue;

      // Only save and regenerate if it's a complete hex color
      if (this.isCompleteHex(formattedValue)) {
        this.isColorUpdating = true;
        this.saveCustomizations();
        this.onShareOptionChange();
        setTimeout(() => this.isColorUpdating = false, 100);
      }
    }
  }

  validateHexInput() {
    // On blur, ensure we have a valid complete hex color
    if (!this.isCompleteHex(this.accentColor)) {
      // Reset to default if invalid
      this.accentColor = '#f4b942';
      this.saveCustomizations();
      this.onShareOptionChange();
    }
  }

  private isValidHexFormat(hex: string): boolean {
    // Allow partial hex input (e.g., #f, #ff, #fff)
    return /^#[0-9A-Fa-f]{0,6}$/.test(hex);
  }

  private isCompleteHex(hex: string): boolean {
    // Check if it's a complete 6-digit hex color
    return /^#[0-9A-Fa-f]{6}$/.test(hex);
  }

  hasAnyCustomizations(): boolean {
    return this.customAgentImageUrl !== null ||
           this.customBackgroundImageUrl !== null ||
           this.customBarImageUrl !== null ||
           this.accentColor !== '#f4b942';
  }

  async resetAllCustomizations() {
    if (!this.selectedBuild) return;

    try {
      // Delete from IndexedDB
      await this.buildService['db'].deleteShareCustomization(this.selectedBuild.agentId);

      // Reset local state
      this.customAgentImageUrl = null;
      this.customBackgroundImageUrl = null;
      this.customBarImageUrl = null;
      this.agentImageArtist = '';
      this.backgroundImageArtist = '';
      this.barImageArtist = '';
      this.accentColor = '#F4B942'; // Reset to default gold
      this.hexInputValue = '#F4B942'; // Sync hex input

      // Regenerate the image with defaults
      this.onShareOptionChange();
    } catch (error) {
      console.error('Failed to reset customizations:', error);
    }
  }

  toggleCustomizationOptions() {
    this.customizationOptionsExpanded = !this.customizationOptionsExpanded;
  }

  // Check IndexedDB storage quota and warn if approaching limit
  private async checkStorageQuota(): Promise<void> {
    try {
      if ('storage' in navigator && 'estimate' in navigator.storage) {
        const estimate = await navigator.storage.estimate();
        const usage = estimate.usage || 0;
        const quota = estimate.quota || 0;

        if (quota > 0) {
          const usageInMB = usage / (1024 * 1024);
          const quotaInMB = quota / (1024 * 1024);
          const percentUsed = (usage / quota) * 100;

          console.log(`Storage: ${usageInMB.toFixed(2)}MB / ${quotaInMB.toFixed(2)}MB (${percentUsed.toFixed(1)}%)`);

          // Warn if over 80% capacity
          if (percentUsed > 80) {
            alert(
              `Warning: You're approaching the browser storage limit!\n\n` +
              `Used: ${usageInMB.toFixed(1)}MB / ${quotaInMB.toFixed(1)}MB (${percentUsed.toFixed(1)}%)\n\n` +
              `Consider clearing some customizations for agents you don't use to free up space.`
            );
          }
        }
      }
    } catch (error) {
      console.error('Failed to check storage quota:', error);
      // Don't block on error - storage API might not be available
    }
  }

  onArtistCreditChange() {
    // Prevent triggering during image generation to avoid loops
    if (this.isGeneratingShareImage) return;

    this.saveCustomizations();
    this.artistCreditChange$.next();
  }

  async saveCustomizations() {
    if (!this.selectedBuild) return;

    try {
      const agentId = this.selectedBuild.agentId;

      await this.buildService['db'].saveShareCustomization({
        agentId,
        customAgentImage: this.customAgentImageUrl || undefined,
        customBackgroundImage: this.customBackgroundImageUrl || undefined,
        customBarImage: this.customBarImageUrl || undefined,
        agentImageArtist: this.agentImageArtist || undefined,
        backgroundImageArtist: this.backgroundImageArtist || undefined,
        barImageArtist: this.barImageArtist || undefined,
        accentColor: this.accentColor
      });

      console.log(`Saved customizations for agent ${agentId}`);

      // Check storage quota after saving
      await this.checkStorageQuota();
    } catch (error) {
      console.error('Failed to save customizations to IndexedDB:', error);

      // Check if it's a quota error
      if (error instanceof DOMException && error.name === 'QuotaExceededError') {
        alert(
          'Storage limit exceeded! Your customizations could not be saved.\n\n' +
          'Please clear some existing customizations for other agents to free up space.'
        );
      } else {
        alert(
          'Failed to save customizations. Please try again or contact support if the issue persists.'
        );
      }
    }
  }

  private async loadCustomizations() {
    if (!this.selectedBuild) return;

    try {
      const agentId = this.selectedBuild.agentId;
      const customization = await this.buildService['db'].getShareCustomization(agentId);

      if (customization) {
        this.customAgentImageUrl = customization.customAgentImage || null;
        this.customBackgroundImageUrl = customization.customBackgroundImage || null;
        this.customBarImageUrl = customization.customBarImage || null;
        this.agentImageArtist = customization.agentImageArtist || '';
        this.backgroundImageArtist = customization.backgroundImageArtist || '';
        this.barImageArtist = customization.barImageArtist || '';
        this.accentColor = customization.accentColor || '#f4b942';
      } else {
        // No customization found, use defaults
        this.customAgentImageUrl = null;
        this.customBackgroundImageUrl = null;
        this.customBarImageUrl = null;
        this.agentImageArtist = '';
        this.backgroundImageArtist = '';
        this.barImageArtist = '';
        this.accentColor = '#f4b942';
      }

      this.hexInputValue = this.accentColor; // Sync hex input
    } catch (error) {
      console.error('Failed to load customizations from IndexedDB:', error);
      // Fall back to defaults on error
      this.customAgentImageUrl = null;
      this.customBackgroundImageUrl = null;
      this.customBarImageUrl = null;
      this.accentColor = '#f4b942';
      this.hexInputValue = this.accentColor;
    }
  }

  // =====================================
  // Enka Network UID Import
  // =====================================

  loadUidHistory() {
    try {
      const stored = localStorage.getItem(this.UID_HISTORY_KEY);
      if (stored) {
        this.uidHistory = JSON.parse(stored);
      }
    } catch (error) {
      console.error('Failed to load UID history:', error);
      this.uidHistory = [];
    }
  }

  saveUidHistory() {
    try {
      localStorage.setItem(
        this.UID_HISTORY_KEY,
        JSON.stringify(this.uidHistory),
      );
    } catch (error) {
      console.error('Failed to save UID history:', error);
    }
  }

  addToUidHistory(uid: string, username: string) {
    const trimmedUid = uid.trim();
    if (!trimmedUid) return;

    // Remove if already exists (to move to front)
    this.uidHistory = this.uidHistory.filter((u) => u.uid !== trimmedUid);

    // Add to front
    this.uidHistory.unshift({ uid: trimmedUid, username });

    // Keep only last MAX_UID_HISTORY items
    if (this.uidHistory.length > this.MAX_UID_HISTORY) {
      this.uidHistory = this.uidHistory.slice(0, this.MAX_UID_HISTORY);
    }

    this.saveUidHistory();
  }

  async selectUidFromHistory(historyItem: { uid: string; username: string }) {
    this.showUidHistoryDropdown = false;

    // Use global loading overlay for better UX
    this.loadingService.show(`Fetching data for ${historyItem.username}...`);

    try {
      const enka = await this.loadEnkaServices();

      // Fetch data from Enka API
      const enkaResult = await firstValueFrom(
        enka.api.fetchPlayerData(historyItem.uid)
      );

      if (!enkaResult) {
        throw new Error('No data received from provided UID');
      }

      this.loadingService.hide();

      if (!(await this.confirmImportOwnership(historyItem.uid, enkaResult.playerName))) {
        return;
      }

      this.loadingService.show('Comparing builds...');

      // Compare with existing builds
      const comparison = await enka.importer.compareBuilds(
        enkaResult.builds,
      );

      this.loadingService.hide();

      // Show confirmation dialog if there are changes
      if (
        comparison.newBuilds.length > 0 ||
        comparison.updatedBuilds.length > 0
      ) {
        const summary = this.buildImportSummaryMessage(
          enka.importer,
          comparison,
          enkaResult,
        );

        await this.handleUnknownAgents(enkaResult);

        this.showConfirmation(
          'Import from UID',
          `Found player: ${enkaResult.playerName}

          ${summary}

          Do you want to import these builds?`,
          async () => {
            try {
              this.loadingService.show('Importing builds...');
              const result = await enka.importer.importBuilds(
                comparison,
                true,
              );

              // The saved builds now reflect this UID.
              this.setOwningUid(historyItem.uid);

              // Reload builds to show the imported data
              await this.buildService.loadBuilds();
              this.loadingService.hide();
            } catch (error) {
              this.loadingService.hide();
              console.error('Import error:', error);
              this.showInfo(
                'Import failed',
                error instanceof Error
                  ? error.message
                  : 'Failed to import builds'
              );
            }
          },
          'Import',
          'Cancel',
        );
      } else {
        await this.handleUnknownAgents(enkaResult);
        this.showInfo('Nothing to import', this.buildNoChangesMessage(enkaResult));
      }
    } catch (error) {
      this.loadingService.hide();
      console.error('Enka API error:', error);
      this.showInfo(
        'Import failed',
        error instanceof Error
          ? error.message
          : 'Failed to fetch data from provided UID'
      );
    }
  }

  /**
   * Build the message shown when an import produced no importable changes.
   *
   * "All builds are already up to date" is only true when we actually recognised
   * every agent on the profile. If agents were dropped because they're missing
   * from local game data, saying "up to date" hides the real problem - the user
   * sees brand new agents in game and no explanation for why they never import.
   */
  private buildNoChangesMessage(enkaResult: EnkaImportResult): string {
    // An empty showcase is the most common reason an import finds nothing. The
    // profile loads fine, so this is not an error - the agents simply were not
    // published in game. Saying "up to date" here sends the user looking for a
    // bug in the app instead of at their in-game showcase settings.
    if (enkaResult.showcaseCount === 0) {
      return (
        'No agents found in your in-game Character Showcase, so there was ' +
        'nothing to import. In ZZZ, open your profile, add the agents you ' +
        'want to import to your showcase, and make sure "Show Character ' +
        'Details" is enabled. Then wait a few minutes and try again.'
      );
    }

    const skipped = enkaResult.unknownAgentIds.length;

    if (skipped === 0) {
      // Only showcased agents are ever present in an Enka response, so "up to
      // date" is a claim about those agents alone. Naming them matters: an
      // agent left out of the showcase is silently untouched by the import,
      // and a bare "all up to date" reads as though it was checked and
      // matched - sending the user hunting for a bug when the real answer is
      // that the agent was never in the response.
      const names = enkaResult.builds
        .map(build => this.getAgentName(build.agentId))
        .filter((name): name is string => !!name)
        .sort();

      const checked = names.length > 0
        ? `\n\nChecked: ${names.join(', ')}.`
        : '';

      return (
        'All showcased builds are already up to date!' +
        checked +
        '\n\nOnly agents in your in-game Character Showcase can be imported. ' +
        'Anyone not listed above was left unchanged.'
      );
    }

    return `No builds were imported. ${this.buildSkippedAgentNotice(skipped)}`;
  }

  /** Display name for an agent id, from loaded reference data. */
  private getAgentName(agentId: string): string | undefined {
    return this.referenceAgentsById.get(agentId)?.name;
  }

  private getOwningUid(): string | null {
    try {
      return localStorage.getItem(this.OWNING_UID_KEY);
    } catch {
      return null;
    }
  }

  private setOwningUid(uid: string): void {
    try {
      localStorage.setItem(this.OWNING_UID_KEY, uid);
    } catch {
      // Storage unavailable (private mode, quota). The guard simply does not
      // fire; imports still work.
    }
  }

  /**
   * Confirm before an import from a different UID replaces existing builds.
   *
   * Resolves true to proceed. The first import of all claims ownership without
   * prompting - there is nothing to overwrite yet.
   */
  private confirmImportOwnership(uid: string, playerName: string): Promise<boolean> {
    const owningUid = this.getOwningUid();

    // Same account, or nothing imported yet: nothing to protect.
    if (!owningUid || owningUid === uid) {
      return Promise.resolve(true);
    }

    // Only builds that would actually be replaced are worth warning about.
    if (this.builds.length === 0) {
      return Promise.resolve(true);
    }

    return new Promise<boolean>(resolve => {
      this.showConfirmation(
        'Import from a different UID?',
        `Your saved builds came from UID ${owningUid}, but you are importing ` +
          `UID ${uid} (${playerName}).\n\n` +
          'Any agent you both have will be overwritten with their levels, ' +
          'mindscapes, W-Engines and discs. Your own data for those agents ' +
          'cannot be recovered.\n\n' +
          'Continue?',
        () => resolve(true),
        'Overwrite my builds',
        'Cancel',
        () => resolve(false),
      );
    });
  }

  /**
   * Shared wording for agents dropped because local game data is out of date.
   * Used both when nothing imported and when only some agents imported.
   */
  private buildSkippedAgentNotice(skipped: number): string {
    const agentWord = skipped === 1 ? 'agent' : 'agents';
    const verb = skipped === 1 ? 'was' : 'were';

    return (
      `${skipped} ${agentWord} on this profile ${verb} skipped because your ` +
      `game data is out of date. Reload the page to update it, then import again.`
    );
  }

  /**
   * Import summary plus a warning about any agents that were skipped, so a
   * partial import doesn't look like a complete one.
   */
  private buildImportSummaryMessage(
    // Passed in rather than resolved here: the service is lazily loaded, and
    // every caller already has it in hand, so this stays synchronous.
    importer: EnkaImportService,
    comparison: ImportComparison,
    enkaResult: EnkaImportResult,
  ): string {
    const summary = importer.generateImportSummary(comparison);
    const skipped = enkaResult.unknownAgentIds.length;

    if (skipped === 0) {
      return summary;
    }

    return `${summary}\n\nNote: ${this.buildSkippedAgentNotice(skipped)}`;
  }

  /**
   * Flag reference data as stale so the next startup re-seeds it from assets.
   * Recovers users whose local agent list predates a newly released agent.
   */
  private async handleUnknownAgents(enkaResult: EnkaImportResult): Promise<void> {
    if (enkaResult.unknownAgentIds.length === 0) {
      return;
    }

    console.warn(
      `Enka import skipped ${enkaResult.unknownAgentIds.length} unknown agent(s):`,
      enkaResult.unknownAgentIds,
    );

    try {
      await this.dbService.invalidateReferenceData();
    } catch (error) {
      console.error('Failed to invalidate reference data:', error);
    }
  }

  toggleUidHistoryDropdown() {
    this.showUidHistoryDropdown = !this.showUidHistoryDropdown;
    this.cdr.markForCheck();
  }

  clearUidHistory() {
    this.uidHistory = [];
    this.saveUidHistory();
    this.showUidHistoryDropdown = false;
    this.cdr.markForCheck();
  }

  openEnkaImportModal() {
    this.showEnkaImportModal = true;
    this.enkaImportError = '';
    this.enkaImportSuccess = '';
    this.enkaUid = '';
    this.showUidHistoryDropdown = false;
    this.cdr.markForCheck();
  }

  closeEnkaImportModal() {
    this.showEnkaImportModal = false;
    this.enkaUid = '';
    this.enkaImportError = '';
    this.enkaImportSuccess = '';
    this.showUidHistoryDropdown = false;
    this.cdr.markForCheck();
  }

  async importFromEnka() {
    if (!this.enkaUid.trim()) {
      this.enkaImportError = 'Please enter a valid UID';
      this.cdr.markForCheck();
      return;
    }

    this.isImportingFromEnka = true;
    this.enkaImportError = '';
    this.enkaImportSuccess = '';
    this.cdr.markForCheck();

    try {
      const enka = await this.loadEnkaServices();

      // Fetch data from Enka API
      const enkaResult = await firstValueFrom(
        enka.api.fetchPlayerData(this.enkaUid)
      );

      if (!enkaResult) {
        throw new Error('No data received from provided UID');
      }

      // Captured now: closeEnkaImportModal() clears this.enkaUid before the
      // confirmation callback below runs.
      const importedUid = this.enkaUid;

      // Add UID to history on successful fetch
      this.addToUidHistory(importedUid, enkaResult.playerName);

      if (!(await this.confirmImportOwnership(importedUid, enkaResult.playerName))) {
        this.isImportingFromEnka = false;
        this.cdr.markForCheck();
        return;
      }

      // Compare with existing builds
      const comparison = await enka.importer.compareBuilds(
        enkaResult.builds,
      );

      // Show confirmation dialog if there are changes
      if (
        comparison.newBuilds.length > 0 ||
        comparison.updatedBuilds.length > 0
      ) {
        const summary = this.buildImportSummaryMessage(
          enka.importer,
          comparison,
          enkaResult,
        );

        await this.handleUnknownAgents(enkaResult);

        // Close the Enka import modal before showing confirmation dialog
        this.closeEnkaImportModal();

        this.showConfirmation(
          'Import from UID',
          `Found player: ${enkaResult.playerName}

          ${summary}

          Do you want to import these builds?`,
          async () => {
            try {
              const result = await enka.importer.importBuilds(
                comparison,
                true,
              );

              // The saved builds now reflect this UID.
              this.setOwningUid(importedUid);

              // Reload builds to show the imported data
              await this.buildService.loadBuilds();

            } catch (error) {
              console.error('Import error:', error);
              // Re-open the Enka modal to show error
              this.enkaImportError =
                error instanceof Error
                  ? error.message
                  : 'Failed to import builds';
              this.openEnkaImportModal();
            }
          },
          'Import',
          'Cancel',
        );
      } else {
        await this.handleUnknownAgents(enkaResult);

        // An empty showcase or stale game data are both problems the user needs
        // to act on, so surface them as errors and leave the modal open rather
        // than auto-dismissing. Only a genuine "nothing changed" is a success.
        if (
          enkaResult.showcaseCount === 0 ||
          enkaResult.unknownAgentIds.length > 0
        ) {
          this.enkaImportError = this.buildNoChangesMessage(enkaResult);
          this.cdr.markForCheck();
        } else {
          this.enkaImportSuccess = this.buildNoChangesMessage(enkaResult);
          this.cdr.markForCheck();

          // Close modal after 2 seconds
          setTimeout(() => {
            this.closeEnkaImportModal();
          }, 2000);
        }
      }
    } catch (error) {
      console.error('Enka API error:', error);
      this.enkaImportError =
        error instanceof Error
          ? error.message
          : 'Failed to fetch data from provided UID';
      this.cdr.markForCheck();
    } finally {
      this.isImportingFromEnka = false;
      this.cdr.markForCheck();
    }
  }

  // ============================================================================
  // UPGRADE PLAN METHODS
  // ============================================================================

  /**
   * Get all upgrade plans for the selected build's agent
   */
  getPlansForSelectedAgent(): UpgradePlan[] {
    if (!this.selectedBuild) {
      return [];
    }

    // Filter from locally stored plans for proper change detection
    return this.availablePlans.filter(
      (plan) => plan.agentId === this.selectedBuild!.agentId,
    );
  }

  /**
   * Handle upgrade plan change
   * Recalculates disc scores and build score with new plan's priorities/breakpoints
   */
  async onUpgradePlanChange(): Promise<void> {
    if (!this.selectedBuild) {
      return;
    }

    try {
      // Update the build with the new active plan ID
      // This will trigger a recalculation in the build service
      await this.buildService.updateBuild(this.selectedBuild.id, {
        activeUpgradePlanId: this.selectedBuild.activeUpgradePlanId,
      });

      this.clearScoreCaches(); // OPTIMIZATION: Invalidate caches when upgrade plan changes
    } catch (error) {
      console.error('Error updating build with upgrade plan:', error);
    }
  }

  // ============================================================================
  // SHARE IMAGE HELPER METHODS
  // ============================================================================

  isRuptureAgent(): boolean {
    if (!this.selectedBuild) return false;
    const agent = this.referenceAgentsById.get(this.selectedBuild!.agentId);
    return agent?.specialty === 'Rupture';
  }

  /**
   * Armorer agents show Sharpness (which auto-accumulates) in place of Energy Regen.
   */
  isArmorerAgent(): boolean {
    if (!this.selectedBuild) return false;
    const agent = this.referenceAgentsById.get(this.selectedBuild!.agentId);
    return agent?.specialty === 'Armorer';
  }

  getMainStats(): Array<{ iconName: string; label: string; value: string }> {
    if (!this.selectedBuild) return [];

    const stats = this.selectedBuild.calculatedStats;
    return [
      { iconName: 'HP', label: 'HP', value: String(stats.hp) },
      // Armorers show Laceration DMG where ATK would normally sit
      ...(this.isArmorerAgent()
        ? [{ iconName: 'Laceration_DMG', label: 'Lac', value: `${stats.lacerationDamage ?? 0}%` }]
        : [{ iconName: 'ATK', label: 'ATK', value: String(stats.atk) }]),
      { iconName: 'DEF', label: 'DEF', value: String(stats.def) },
      { iconName: 'CRIT_Rate', label: 'CRIT', value: `${stats.critRate}%` },
      { iconName: 'CRIT_DMG', label: 'CD', value: `${stats.critDmg}%` },
      { iconName: 'Impact', label: 'Impact', value: String(stats.impact) },
      {
        iconName: 'Anomaly_Mastery',
        label: 'AM',
        value: String(stats.anomalyMastery),
      },
      {
        iconName: 'Anomaly_Proficiency',
        label: 'AP',
        value: String(stats.anomalyProficiency),
      },
      { iconName: 'PEN_Ratio', label: 'PEN%', value: `${stats.penRatio}%` },
      // Conditionally show Sheer Force (Rupture), Sharpness (Armorer), or Energy Regen (others)
      ...(this.isRuptureAgent()
        ? [{ iconName: 'Sheer_Force', label: 'SF', value: String(stats.sheerForce || 0) }]
        : this.isArmorerAgent()
        ? [{ iconName: 'Automatic_Sharpness_Accumulation', label: 'ASA', value: String(stats.sharpnessAutoAccumulation ?? 0) }]
        : [{ iconName: 'Energy_Regen', label: 'ER', value: `${stats.energyRegen}%` }])
    ];
  }

  getWEngineStats(): Array<{ iconName: string; label: string; value: string }> {
    if (!this.selectedBuild?.equippedWEngine) return [];

    const wEngine = this.selectedBuild.equippedWEngine;
    const stats: Array<{ iconName: string; label: string; value: string }> = [];

    // Add the base stat - Armorer W-Engines carry Base DEF where others have Base ATK
    const isDefBase = wEngine.baseStatType === 'DEF';
    stats.push({
      iconName: isDefBase ? 'DEF' : 'ATK',
      label: isDefBase ? 'Base DEF' : 'Base ATK',
      value: String(wEngine.baseAtk),
    });

    // Add substat
    if (wEngine.subStat) {
      const statTypeMap: Record<string, string> = {
        'ATK%': 'ATK',
        'HP%': 'HP',
        'DEF%': 'DEF',
        CRIT_Rate: 'CRIT_Rate',
        CRIT_DMG: 'CRIT_DMG',
        PEN_Ratio: 'PEN_Ratio',
        Energy_Regen: 'Energy_Regen',
        Impact: 'Impact',
        Anomaly_Proficiency: 'Anomaly_Proficiency',
      };

      const iconName =
        statTypeMap[wEngine.subStat.type] || wEngine.subStat.type;
      const isPercent =
        wEngine.subStat.type.includes('%') ||
        wEngine.subStat.type === 'CRIT_Rate' ||
        wEngine.subStat.type === 'CRIT_DMG' ||
        wEngine.subStat.type === 'PEN_Ratio' ||
        wEngine.subStat.type === 'Energy_Regen' ||
        wEngine.subStat.type === 'Anomaly_Mastery';

      stats.push({
        iconName: iconName,
        label: this.formatWEngineStatType(wEngine.subStat.type),
        value: isPercent
          ? `${wEngine.subStat.value}%`
          : String(wEngine.subStat.value),
      });
    }

    return stats;
  }

  // Format W-Engine substat value with % only for percentage stats
  formatWEngineSubstatValue(subStat: { type: string; value: number }): string {
    const isPercent =
      subStat.type.includes('%') ||
      subStat.type === 'CRIT_Rate' ||
      subStat.type === 'CRIT_DMG' ||
      subStat.type === 'PEN_Ratio' ||
      subStat.type === 'Energy_Regen' ||
      subStat.type === 'Anomaly_Mastery' ||
      subStat.type === 'Impact';

    return isPercent ? `${subStat.value}%` : String(subStat.value);
  }

  getDiscSetByName(name: string): DiscSet | undefined {
    return this.discSetService.getDiscSetByName(name);
  }

  /**
   * Resolved icon paths, keyed by the W-Engine's own icon path.
   *
   * This is bound to a <video [src]> in the template, so it is re-evaluated on
   * every change detection pass. Returning a freshly built string each time
   * gives the element a "new" src and makes the browser re-request the video -
   * which for a multi-megabyte animation means downloading it repeatedly and
   * restarting playback. Caching keeps the binding referentially stable.
   */
  private wEngineIconPathCache = new Map<string, string>();

  getWEngineIconPath(wengine: any): string {
    const iconPath = wengine?.icon;
    if (!iconPath) {
      return '';
    }

    const cached = this.wEngineIconPathCache.get(iconPath);
    if (cached !== undefined) {
      return cached;
    }

    // Only show MP4s on true desktop devices, not mobile/tablet
    let resolved = iconPath;

    if (this.isDesktopDevice()) {
      // Extract base filename from icon path
      // e.g., "assets/data/images/wengines/Weapon_S_1051.webp" -> "Weapon_S_1051"
      const fileName = iconPath.split('/').pop()?.replace(/\.(webp|png)$/, '') || '';

      if (fileName) {
        // Add ngsw-bypass query parameter to prevent service worker from caching MP4s
        resolved = `assets/data/images/wengine-gifs/${fileName}.mp4?ngsw-bypass=true`;
      }
    }

    this.wEngineIconPathCache.set(iconPath, resolved);
    return resolved;
  }

  isWEngineAnimated(wengine: any): boolean {
    if (!wengine?.icon) {
      return false;
    }

    // Don't try to animate if the video previously failed to load
    const videoKey = this.getWEngineIconPath(wengine);
    if (this.failedVideoLoads.has(videoKey)) {
      return false;
    }

    return this.isDesktopDevice();
  }

  /**
   * Detect if device is a true desktop (not mobile/tablet)
   * Uses multiple signals: pointer type, touch support, and user agent
   */
  private isDesktopDevice(): boolean {
    if (typeof window === 'undefined') {
      return false;
    }

    // Check for touch capability (mobile/tablet will have touch)
    const hasTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;

    // Check pointer type (fine = mouse, coarse = touch)
    const hasCoarsePointer = window.matchMedia('(pointer: coarse)').matches;

    // Check user agent for mobile keywords
    const userAgent = navigator.userAgent.toLowerCase();
    const isMobileUA = /iphone|ipad|ipod|android|webos|blackberry|windows phone/i.test(userAgent);

    // Device is desktop if:
    // 1. No touch support AND fine pointer (mouse), OR
    // 2. Not identified as mobile in user agent AND width >= 769px
    const isDesktop = (!hasTouch && !hasCoarsePointer) ||
                      (!isMobileUA && window.innerWidth >= 769);

    return isDesktop;
  }

  /**
   * Start playback once the browser has enough data.
   *
   * The `autoplay` attribute only reliably fires when the source is present as
   * the element is created. Here the element is produced by *ngIf and its src
   * arrives via binding immediately afterwards, which Chrome frequently treats
   * as too late - the video loads and then sits on its first frame. Switching
   * agents appears to work only because the element already exists by then,
   * which is why the stall shows up on a fresh page load.
   *
   * play() is still called defensively: it rejects if the browser refuses
   * (autoplay policy), and an unhandled rejection would surface as a console
   * error for something that is purely decorative.
   */
  onWEngineVideoReady(event: Event): void {
    const video = event.target as HTMLVideoElement;
    if (!video.paused) {
      return;
    }

    // Enforce muted as a property before playing. The template binds it, but
    // anything that leaves the element unmuted makes autoplay policy reject
    // play() outright - and a silent decorative icon has no reason to carry
    // audio in the first place.
    video.muted = true;

    void video.play().catch(() => {
      // Still blocked (policy varies by engagement score). The first frame is
      // an acceptable result for a decorative icon.
    });
  }

  onWEngineVideoError(event: any, wengine: any): void {
    // If animated video fails to load, mark it as failed and hide the video element
    // The template will automatically show the static image instead
    const videoKey = this.getWEngineIconPath(wengine);
    this.failedVideoLoads.add(videoKey);

    // Hide the video element that failed
    event.target.style.display = 'none';

    console.warn(`Failed to load W-Engine video: ${videoKey}, falling back to static image`);
  }

  // ===========================
  // Disc Loadout Methods
  // ===========================

  /**
   * Open the disc loadouts modal
   */
  openDiscLoadoutsModal(): void {
    if (!this.selectedBuild) {
      return;
    }

    // Load loadouts for current agent
    this.agentLoadouts = this.discLoadoutService.getLoadoutsByAgentId(this.selectedBuild.agentId);
    this.selectedLoadoutForPreview = null;
    this.loadoutPreviewStats = null;
    this.loadoutValidation = null;
    this.newLoadoutName = '';
    this.showLoadoutsModal = true;

    this.cdr.markForCheck();
  }

  /**
   * Close the loadouts modal
   */
  closeLoadoutsModal(): void {
    this.showLoadoutsModal = false;
    this.selectedLoadoutForPreview = null;
    this.loadoutPreviewStats = null;
    this.loadoutValidation = null;
    this.newLoadoutName = '';
    this.showSaveCurrentForm = false;
    this.showCreateEmptyForm = false;
    this.newLoadoutDiscs = {};
    this.loadoutCreationSlot = null;

    this.cdr.markForCheck();
  }

  /**
   * Start the "Save Current" flow
   */
  startSaveCurrentLoadout(): void {
    this.showSaveCurrentForm = true;
    this.showCreateEmptyForm = false;
    this.newLoadoutName = '';
    this.newLoadoutDiscs = {};
    this.selectedLoadoutForPreview = null;
    this.cdr.markForCheck();
  }

  /**
   * Cancel the "Save Current" flow
   */
  cancelSaveCurrentLoadout(): void {
    this.showSaveCurrentForm = false;
    this.newLoadoutName = '';
    this.cdr.markForCheck();
  }

  /**
   * Confirm and save current disc configuration as a new loadout
   */
  confirmSaveCurrentLoadout(): void {
    if (!this.selectedBuild) {
      return;
    }

    // Validate name
    if (!this.newLoadoutName || this.newLoadoutName.trim().length === 0) {
      this.errorFields.add('newLoadoutName');
      this.notificationService.warning('Please enter a name for this loadout');
      this.cdr.markForCheck();
      return;
    }
    this.errorFields.delete('newLoadoutName');

    // Check if agent has reached max loadouts
    if (!this.discLoadoutService.canAddLoadout(this.selectedBuild.agentId)) {
      this.notificationService.warning('Maximum of 5 loadouts per agent reached. Please delete an existing loadout first.');
      return;
    }

    // Check if current build has any discs equipped
    const equippedDiscs = this.selectedBuild.equippedDiscs || {};
    if (Object.keys(equippedDiscs).length === 0) {
      this.notificationService.warning('No discs equipped. Please equip at least one disc before saving a loadout.');
      return;
    }

    // Save the loadout
    const loadout = this.discLoadoutService.saveLoadout(
      this.newLoadoutName,
      this.selectedBuild.agentId,
      equippedDiscs
    );

    if (loadout) {
      // Refresh the loadout list
      this.agentLoadouts = this.discLoadoutService.getLoadoutsByAgentId(this.selectedBuild.agentId);
      this.newLoadoutName = '';
      this.showSaveCurrentForm = false;
      this.loadoutSetCountCache.clear(); // Clear cache when loadouts change
      this.notificationService.success(`Loadout "${loadout.name}" saved successfully!`);
      this.cdr.markForCheck();
    } else {
      this.notificationService.error('Failed to save loadout. Please try again.');
    }
  }

  /**
   * Start the "Create Empty" flow
   */
  startCreateEmptyLoadout(): void {
    this.showCreateEmptyForm = true;
    this.showSaveCurrentForm = false;
    this.newLoadoutName = '';
    this.newLoadoutDiscs = {};
    this.selectedLoadoutForPreview = null;
    this.cdr.markForCheck();
  }

  /**
   * Cancel the "Create Empty" flow
   */
  cancelCreateEmptyLoadout(): void {
    this.showCreateEmptyForm = false;
    this.newLoadoutName = '';
    this.newLoadoutDiscs = {};
    this.cdr.markForCheck();
  }

  /**
   * Open disc picker for a specific slot when creating an empty loadout
   */
  openDiscPickerForLoadout(slot: DiscSlot): void {
    // Store which slot we're selecting for
    this.loadoutCreationSlot = slot;

    // Open the existing disc picker
    this.openDiscPicker(slot);
  }

  /**
   * Edit an existing disc in the loadout being created
   */
  openLoadoutDiscEdit(slot: DiscSlot, event?: Event): void {
    if (event) event.stopPropagation();

    // Get the disc for this slot in the new loadout
    const existingDisc = this.newLoadoutDiscs[slot];
    if (!existingDisc) return;

    // Find the disc set
    const discSet = this.referenceDiscSets.find(
      (ds) => ds.name === existingDisc.set,
    );
    if (!discSet) return;

    // Set edit mode state
    this.isEditMode = true;
    this.editingDiscUid = existingDisc.uid;
    this.selectedDiscSlot = slot;
    this.selectedDiscSetForCreation = discSet;
    this.loadoutCreationSlot = slot; // Keep track that we're in loadout mode

    // Pre-populate form data with existing disc stats
    const existingSubStats = existingDisc.subStats.map((s) => ({
      type: s.type,
      value: s.value as string | number,
    }));

    // Pad with empty substats to always have 4 slots
    while (existingSubStats.length < 4) {
      existingSubStats.push({ type: '' as SubStatType, value: '' });
    }

    this.discFormData = {
      mainStatType: existingDisc.mainStat.type,
      mainStatValue: existingDisc.mainStat.value,
      subStats: existingSubStats,
    };

    // Open the form directly (skip picker)
    this.showDiscForm = true;
    this.showDiscPicker = false;
    this.cdr.markForCheck();
  }

  /**
   * Remove a disc from the new loadout being created
   */
  removeDiscFromNewLoadout(slot: string, event: Event): void {
    event.stopPropagation();
    delete this.newLoadoutDiscs[slot];
    this.cdr.markForCheck();
  }

  /**
   * Confirm and create the empty loadout with selected discs
   */
  confirmCreateEmptyLoadout(): void {
    if (!this.selectedBuild) {
      return;
    }

    // Validate name
    if (!this.newLoadoutName || this.newLoadoutName.trim().length === 0) {
      this.errorFields.add('newLoadoutName');
      this.notificationService.warning('Please enter a name for this loadout');
      this.cdr.markForCheck();
      return;
    }
    this.errorFields.delete('newLoadoutName');

    // Check if agent has reached max loadouts
    if (!this.discLoadoutService.canAddLoadout(this.selectedBuild.agentId)) {
      this.notificationService.warning('Maximum of 5 loadouts per agent reached. Please delete an existing loadout first.');
      return;
    }

    // Check if at least one disc is selected
    if (Object.keys(this.newLoadoutDiscs).length === 0) {
      this.notificationService.warning('Please select at least one disc for this loadout.');
      return;
    }

    // Save the loadout
    const loadout = this.discLoadoutService.saveLoadout(
      this.newLoadoutName,
      this.selectedBuild.agentId,
      this.newLoadoutDiscs
    );

    if (loadout) {
      // Refresh the loadout list
      this.agentLoadouts = this.discLoadoutService.getLoadoutsByAgentId(this.selectedBuild.agentId);
      this.newLoadoutName = '';
      this.newLoadoutDiscs = {};
      this.showCreateEmptyForm = false;
      this.loadoutSetCountCache.clear(); // Clear cache when loadouts change
      this.notificationService.success(`Loadout "${loadout.name}" created successfully!`);
      this.cdr.markForCheck();
    } else {
      this.notificationService.error('Failed to create loadout. Please try again.');
    }
  }

  /**
   * Preview a loadout before applying
   */
  previewLoadout(loadout: DiscLoadout): void {
    if (!this.selectedBuild) {
      return;
    }

    this.selectedLoadoutForPreview = loadout;

    // Validate loadout (check if discs still exist)
    this.loadoutValidation = this.discLoadoutService.validateLoadout(loadout, this.allDiscs);

    // Get the agent object for stat calculation
    const agent = this.referenceAgentsById.get(this.selectedBuild!.agentId);
    if (!agent) {
      console.error('[DiscLoadout] Could not find agent:', this.selectedBuild.agentId);
      this.loadoutPreviewStats = null;
      this.cdr.markForCheck();
      return;
    }

    // Set all discs from loadout as enabled
    const enabledDiscs: { [slot: string]: boolean } = {};
    Object.keys(loadout.equippedDiscs).forEach(slot => {
      enabledDiscs[slot] = true;
    });

    // Calculate stats for this loadout
    this.loadoutPreviewStats = this.statCalculator.calculateFinalStats(
      agent,
      this.selectedBuild.level,
      this.selectedBuild.equippedWEngine || null,
      loadout.equippedDiscs,
      this.selectedBuild.mindscapeLevel,
      this.selectedBuild.wEngineRefinement,
      this.selectedBuild.includeWEngineBonuses !== false,
      this.selectedBuild.includeMindscapeBonuses !== false,
      this.selectedBuild.includePassiveBonuses !== false,
      enabledDiscs,
      this.selectedBuild.includeSetBonuses !== false,
      this.selectedBuild.include4pcBonuses !== false
    );

    this.cdr.markForCheck();
  }

  /**
   * Clear loadout preview
   */
  clearLoadoutPreview(): void {
    this.selectedLoadoutForPreview = null;
    this.loadoutPreviewStats = null;
    this.loadoutValidation = null;

    this.cdr.markForCheck();
  }

  /**
   * Apply a loadout to the current build
   */
  async applyLoadout(loadout: DiscLoadout): Promise<void> {
    if (!this.selectedBuild) {
      return;
    }

    // Validate loadout first
    const validation = this.discLoadoutService.validateLoadout(loadout, this.allDiscs);

    // Show warning if some discs are missing
    if (!validation.isValid) {
      const confirmed = confirm(
        `Warning: ${validation.missingSlots.length} disc(s) from this loadout are missing from your inventory.\n\n` +
        `Missing slots: ${validation.missingSlots.join(', ')}\n\n` +
        `Available discs will be equipped. Continue?`
      );

      if (!confirmed) {
        return;
      }
    }

    // Apply available discs only
    const discsToEquip: { [slot: string]: Disc } = {};
    validation.availableSlots.forEach(slot => {
      if (loadout.equippedDiscs[slot]) {
        discsToEquip[slot] = loadout.equippedDiscs[slot];
      }
    });

    // First, unequip all current discs
    const currentSlots = Object.keys(this.selectedBuild.equippedDiscs || {});
    for (const slot of currentSlots) {
      await this.buildService.unequipDisc(this.selectedBuild.id, slot);
    }

    // Then equip the loadout discs
    for (const [slot, disc] of Object.entries(discsToEquip)) {
      await this.buildService.equipDisc(this.selectedBuild.id, disc);
    }

    // Close modal first (use setTimeout to ensure it happens after async operations)
    setTimeout(() => {
      this.closeLoadoutsModal();

      // Show success message with toast notification AFTER modal closes
      if (!validation.isValid) {
        this.notificationService.warning(
          `Loadout applied with warnings: ${validation.availableSlots.length} disc(s) equipped, ${validation.missingSlots.length} skipped (missing)`,
          6000
        );
      } else {
        this.notificationService.success(`Loadout "${loadout.name}" applied successfully!`);
      }
    }, 0);
  }

  /**
   * Delete a loadout
   */
  deleteLoadout(loadout: DiscLoadout): void {
    const confirmed = confirm(`Are you sure you want to delete the loadout "${loadout.name}"?`);

    if (!confirmed) {
      return;
    }

    const success = this.discLoadoutService.deleteLoadout(loadout.id);

    if (success) {
      // Refresh the loadout list
      if (this.selectedBuild) {
        this.agentLoadouts = this.discLoadoutService.getLoadoutsByAgentId(this.selectedBuild.agentId);
      }

      // Clear preview if this was the previewed loadout
      if (this.selectedLoadoutForPreview?.id === loadout.id) {
        this.clearLoadoutPreview();
      }

      this.loadoutSetCountCache.clear(); // Clear cache when loadouts change
      this.notificationService.success(`Loadout "${loadout.name}" deleted successfully.`);
      this.cdr.markForCheck();
    } else {
      this.notificationService.error('Failed to delete loadout. Please try again.');
    }
  }

  /**
   * Get disc set counts for a loadout (e.g., "Woodpecker x4, Hormone x2")
   * OPTIMIZED: Memoized to avoid recalculating on every render
   */
  getLoadoutDiscSetCounts(loadout: DiscLoadout): string {
    // Check cache first
    if (this.loadoutSetCountCache.has(loadout.id)) {
      return this.loadoutSetCountCache.get(loadout.id)!;
    }

    const setCounts: { [setName: string]: number } = {};

    // Count each disc set
    Object.values(loadout.equippedDiscs).forEach(disc => {
      if (disc && disc.set) {
        setCounts[disc.set] = (setCounts[disc.set] || 0) + 1;
      }
    });

    // Convert to string format: "Woodpecker x4, Hormone x2"
    const result = Object.entries(setCounts)
      .sort((a, b) => b[1] - a[1]) // Sort by count descending
      .map(([setName, count]) => `${setName} x${count}`)
      .join(', ');

    // Cache the result
    this.loadoutSetCountCache.set(loadout.id, result);

    return result;
  }

  /**
   * Get remaining loadout slots for current agent
   */
  getRemainingLoadoutSlots(): number {
    if (!this.selectedBuild) {
      return 0;
    }
    return this.discLoadoutService.getRemainingSlots(this.selectedBuild.agentId);
  }

  /**
   * Check if we can add more loadouts
   */
  canAddMoreLoadouts(): boolean {
    if (!this.selectedBuild) {
      return false;
    }
    return this.discLoadoutService.canAddLoadout(this.selectedBuild.agentId);
  }
}
