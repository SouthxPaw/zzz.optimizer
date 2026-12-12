import { ChangeDetectorRef } from '@angular/core';
import { TestBed, ComponentFixture } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { SwUpdate } from '@angular/service-worker';
import { EMPTY } from 'rxjs';

import { CharacterTabComponent } from './character-tab/character-tab.component';
import { CreditsComponent } from './credits/credits.component';
import { DiscSetPickerComponent } from './disc-set-picker/disc-set-picker.component';
import { NotificationComponent } from './notification/notification.component';
import { PrivacyPolicyComponent } from './privacy-policy/privacy-policy.component';
import { UpdateNotificationComponent } from './update-notification/update-notification.component';
import { UpgradePlansComponent } from './upgrade-plans/upgrade-plans.component';
import { UpgradePlan } from '../models/upgrade-plan.model';
import { AgentBuild, BuildService } from '../services/build.service';
import { NotificationService } from '../services/notification.service';

/**
 * Icons and button styles from the UI cleanup.
 *
 * Text glyphs (×, →, ←, ✓, ✗, ⚠) were swapped for Phosphor icons. These specs check the
 * icon actually renders as an SVG, the old glyph is gone, and icon-only
 * buttons still have an accessible name now that their text is an image.
 */
describe('UI icons and button styles', () => {
  let httpMock: HttpTestingController;

  beforeEach(() => {
    spyOn(console, 'error');
    spyOn(console, 'warn');
    spyOn(console, 'log');

    TestBed.configureTestingModule({
      imports: [HttpClientTestingModule, NoopAnimationsModule],
      providers: [
        provideRouter([]),
        {
          provide: SwUpdate,
          useValue: {
            isEnabled: false,
            versionUpdates: EMPTY,
            unrecoverable: EMPTY,
            checkForUpdate: () => Promise.resolve(false),
            activateUpdate: () => Promise.resolve(false),
          },
        },
      ],
    });
    httpMock = TestBed.inject(HttpTestingController);
  });

  function flushPendingRequests(): void {
    httpMock.match(() => true).forEach(r =>
      r.flush({}, { status: 404, statusText: 'Not Found' })
    );
  }

  afterEach(() => flushPendingRequests());

  function render<T>(fixture: ComponentFixture<T>): HTMLElement {
    fixture.detectChanges();
    flushPendingRequests();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  /** The button renders an SVG icon and no leftover text glyph. */
  function expectIconOnly(button: Element | null, glyph: string): void {
    expect(button).withContext('button exists').not.toBeNull();
    expect(button!.querySelector('ng-icon svg')).withContext('renders an SVG').not.toBeNull();
    expect(button!.textContent ?? '').not.toContain(glyph);
  }

  describe('NotificationComponent', () => {
    it('closes with an icon button that has an accessible name', () => {
      const fixture = TestBed.createComponent(NotificationComponent);
      fixture.detectChanges();
      TestBed.inject(NotificationService).show('Saved', 'success', 0);
      const el = render(fixture);

      const close = el.querySelector('.notification-close');
      expectIconOnly(close, '×');
      expect(close!.getAttribute('aria-label')).toBe('Dismiss notification');
    });
  });

  describe('DiscSetPickerComponent', () => {
    it('closes with an icon button', () => {
      const fixture = TestBed.createComponent(DiscSetPickerComponent);
      const el = render(fixture);

      const close = el.querySelector('.close-btn');
      expectIconOnly(close, '×');
      expect(close!.getAttribute('aria-label')).toBe('Close modal');
    });
  });

  describe('PrivacyPolicyComponent', () => {
    it('shows an arrow icon on the back link instead of a text arrow', () => {
      const el = render(TestBed.createComponent(PrivacyPolicyComponent));

      const back = el.querySelector('.back-button');
      expectIconOnly(back, '←');
      expect(back!.textContent!.trim()).toBe('Back to Characters');
    });
  });

  describe('CreditsComponent', () => {
    it('has no text arrows on its links', () => {
      const el = render(TestBed.createComponent(CreditsComponent));

      const links = Array.from(el.querySelectorAll('.credit-link'));
      expect(links.length).toBeGreaterThan(0);
      links.forEach(link => expect(link.textContent).not.toContain('→'));
    });
  });

  describe('UpdateNotificationComponent', () => {
    it('renders the refresh icon from the icon library', () => {
      const fixture = TestBed.createComponent(UpdateNotificationComponent);
      // ngOnInit sets updateAvailable from the service, so show the popup
      // afterwards the same way the dev "Test Update" button does.
      fixture.detectChanges();
      fixture.componentInstance.testUpdateNotification();
      const el = render(fixture);

      expect(el.querySelector('.update-icon ng-icon svg')).not.toBeNull();
    });
  });

  describe('CharacterTabComponent warning icons', () => {
    it('shows the Enka cache note with an icon instead of an emoji', () => {
      const fixture = TestBed.createComponent(CharacterTabComponent);
      render(fixture);
      fixture.componentInstance.showEnkaImportModal = true;
      fixture.debugElement.injector.get(ChangeDetectorRef).markForCheck();
      fixture.detectChanges();

      const icon = fixture.nativeElement.querySelector('.alert-warning .alert-icon');
      expect(icon).withContext('cache note shown').not.toBeNull();
      expect(icon.querySelector('ng-icon svg')).withContext('renders an SVG').not.toBeNull();
      expect(icon.textContent).not.toContain('⚠');
    });
  });

  /** A build with one disc in Drive1, enough for the build panel to render. */
  function testBuild(): AgentBuild {
    return {
      id: 'build-1', agentId: '1601', name: 'Test', element: 'Fire', specialty: 'Attack',
      level: 60, mindscapeLevel: 0, wEngineRefinement: 1,
      equippedDiscs: {
        Drive1: {
          uid: 'disc-1', slot: 'Drive1', set: 'Test Set', rarity: 'S', level: 15, lock: false,
          mainStat: { type: 'HP', value: 2200 },
          subStats: [{ type: 'CRIT_Rate', value: 2.4, rolls: 1 }],
        },
      },
      calculatedStats: {}, score: 0, createdAt: new Date(), updatedAt: new Date(),
    } as unknown as AgentBuild;
  }

  describe('CharacterTabComponent disc unequip button', () => {
    it('sits in the disc header and unequips without opening the disc editor', () => {
      const fixture = TestBed.createComponent(CharacterTabComponent);
      render(fixture);
      const tab = fixture.componentInstance;
      tab.selectedBuild = testBuild();
      const unequipped = spyOn(TestBed.inject(BuildService), 'unequipDisc').and.resolveTo();
      const edit = spyOn(tab, 'openDiscEdit');
      fixture.debugElement.injector.get(ChangeDetectorRef).markForCheck();
      fixture.detectChanges();

      const button = fixture.nativeElement.querySelector('.disc-card .unequip-btn') as HTMLButtonElement;
      expect(button).withContext('button rendered').not.toBeNull();
      expect(button.closest('.disc-header-right')).withContext('inside the header row').not.toBeNull();
      expect(button.getAttribute('aria-label')).toBe('Unequip disc');
      expectIconOnly(button, '×');

      button.click();
      expect(unequipped).toHaveBeenCalledWith('build-1', 'Drive1');
      expect(edit).not.toHaveBeenCalled();
    });
  });

  describe('CharacterTabComponent W-Engine picker', () => {
    it('lists W-Engines alphabetically with no Sort By menu', () => {
      const fixture = TestBed.createComponent(CharacterTabComponent);
      render(fixture);
      const tab = fixture.componentInstance;
      tab.referenceWEngines = ['Steel Cushion', 'Crimson Thirst', 'Deep Sea Visitor']
        .map((name, i) => ({ id: `w${i}`, name, rarity: 'S', specialty: 'Attack', baseAtk: 700 - i } as any));
      tab.selectedBuild = testBuild();

      expect(tab.getFilteredWEngines().map(w => w.name))
        .toEqual(['Crimson Thirst', 'Deep Sea Visitor', 'Steel Cushion']);

      tab.showWEnginePicker = true;
      fixture.debugElement.injector.get(ChangeDetectorRef).markForCheck();
      fixture.detectChanges();
      const labels = Array.from(fixture.nativeElement.querySelectorAll('.wengine-picker-controls label'))
        .map(l => (l as HTMLElement).textContent!.trim());
      expect(labels).withContext('picker rendered').toContain('Rank');
      expect(labels).not.toContain('Sort By');
    });
  });

  describe('UpgradePlansComponent main stat toggles', () => {
    it('marks OK and Bad main stats with icons instead of text glyphs', () => {
      const fixture = TestBed.createComponent(UpgradePlansComponent);
      render(fixture);
      const component = fixture.componentInstance;
      const [badStat] = component.getMainStatsForSlot('Drive4');
      const plan: UpgradePlan = {
        id: 'test-plan',
        name: 'Test Plan',
        agentId: 'test-agent',
        setPreferences: { type: '4pc+2pc', preferredSets: [] },
        mainStatPreferences: { Drive4: { [badStat]: 'Not Acceptable' }, Drive5: {}, Drive6: {} },
        substatPriorities: {},
        customBreakpoints: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      component.selectedPlan = plan;
      fixture.debugElement.injector.get(ChangeDetectorRef).markForCheck();
      fixture.detectChanges();

      const statuses = Array.from(fixture.nativeElement.querySelectorAll('.main-stat-item .stat-status')) as HTMLElement[];
      const labels = statuses.map(s => s.textContent!.trim());
      expect(labels).toContain('OK');
      expect(labels).toContain('Bad');
      statuses.forEach(s => {
        expect(s.querySelector('ng-icon svg')).withContext('renders an SVG').not.toBeNull();
        expect(s.textContent).not.toMatch(/[✓✗]/);
      });
    });
  });

  describe('CharacterTabComponent confirm dialog', () => {
    function confirmButton(fixture: ComponentFixture<CharacterTabComponent>): HTMLElement {
      fixture.detectChanges();
      return fixture.nativeElement.querySelector('button[aria-label="Confirm action"]');
    }

    let fixture: ComponentFixture<CharacterTabComponent>;

    beforeEach(() => {
      fixture = TestBed.createComponent(CharacterTabComponent);
      render(fixture);
    });

    it('uses the red danger button by default', () => {
      fixture.componentInstance.showConfirmation('Delete Build', 'Sure?', () => {}, 'Delete');
      const button = confirmButton(fixture);

      expect(button.classList).toContain('btn-danger');
      expect(button.classList).not.toContain('btn-primary');
    });

    it('uses the normal primary button for routine confirmations', () => {
      fixture.componentInstance.showConfirmation(
        'Import from UID', 'Import?', () => {}, 'Import', 'Cancel', undefined, false,
      );
      const button = confirmButton(fixture);

      expect(button.classList).toContain('btn-primary');
      expect(button.classList).not.toContain('btn-danger');
    });

    it('goes back to danger for the next dialog after a routine one', () => {
      const tab = fixture.componentInstance;
      tab.showConfirmation('Import from UID', 'Import?', () => {}, 'Import', 'Cancel', undefined, false);
      tab.closeConfirmDialog();
      tab.showConfirmation('Delete Build', 'Sure?', () => {}, 'Delete');

      expect(confirmButton(fixture).classList).toContain('btn-danger');
    });
  });
});
