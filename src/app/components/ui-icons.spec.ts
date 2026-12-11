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
import { NotificationService } from '../services/notification.service';

/**
 * Icons and button styles from the UI cleanup.
 *
 * Text glyphs (×, →, ←) were swapped for Lucide icons. These specs check the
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
    expect(button!.querySelector('lucide-icon svg')).withContext('renders an SVG').not.toBeNull();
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

      expect(el.querySelector('.update-icon lucide-icon svg')).not.toBeNull();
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
