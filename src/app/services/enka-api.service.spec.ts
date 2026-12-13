import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { firstValueFrom } from 'rxjs';
import { EnkaApiService } from './enka-api.service';
import { DbService } from './db.service';
import { environment } from '../../environments/environment';
import { UID_IMPORT_MESSAGES, UidImportError } from '../utils/uid-import-errors';

/**
 * A failed UID fetch must always end in one of the plain messages in
 * UID_IMPORT_MESSAGES: never a status code, and never text from the profile
 * service or the browser.
 */

const UID = '1234567890';

describe('EnkaApiService errors', () => {
  let service: EnkaApiService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: DbService, useValue: {} },
      ],
    });
    service = TestBed.inject(EnkaApiService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  /** Start a fetch, answer it, and return the error it ends with. */
  function failWith(status: number, body: object = { error: 'raw upstream text' }): Promise<unknown> {
    const result = firstValueFrom(service.fetchPlayerData(UID)).then(
      () => fail('expected the fetch to fail'),
      error => error
    );
    http.expectOne(r => r.url.startsWith(environment.enkaProxyUrl))
      .flush(body, { status, statusText: 'Status text' });
    return result;
  }

  const cases: [number, string][] = [
    [400, UID_IMPORT_MESSAGES.badUid],
    [403, UID_IMPORT_MESSAGES.refused],
    [404, UID_IMPORT_MESSAGES.notFound],
    [424, UID_IMPORT_MESSAGES.maintenance],
    [500, UID_IMPORT_MESSAGES.serviceDown],
    [502, UID_IMPORT_MESSAGES.serviceDown],
    [503, UID_IMPORT_MESSAGES.serviceDown],
    [504, UID_IMPORT_MESSAGES.serviceDown],
    [418, UID_IMPORT_MESSAGES.fetchFailed],
  ];

  for (const [status, message] of cases) {
    it(`a ${status} response shows a plain message`, async () => {
      const error = await failWith(status);

      expect(error instanceof UidImportError).toBeTrue();
      expect((error as Error).message).toBe(message);
      expect((error as Error).message).not.toContain(String(status));
      expect((error as Error).message).not.toContain('raw upstream text');
    });
  }

  it('no connection shows the offline message', async () => {
    const result = firstValueFrom(service.fetchPlayerData(UID)).catch(e => e);
    http.expectOne(() => true).error(new ProgressEvent('error'), { status: 0 });

    expect((await result).message).toBe(UID_IMPORT_MESSAGES.offline);
  });

  it('our own rate limit says to wait a minute, without retrying', async () => {
    const error = await failWith(429, { error: 'proxy_rate_limited' });

    expect((error as Error).message).toBe(UID_IMPORT_MESSAGES.tooManyImports);
  });

  it('the profile service being busy retries, then says so', fakeAsync(() => {
    let error: any;
    service.fetchPlayerData(UID).subscribe({ error: e => (error = e) });

    // First try plus three retries, with backoff in between
    for (let attempt = 0; attempt < 4; attempt++) {
      http.expectOne(() => true).flush({}, { status: 429, statusText: 'Too Many Requests' });
      tick(2000);
    }

    expect(error.message).toBe(UID_IMPORT_MESSAGES.serviceBusy);
  }));

  it('a response that is not a profile shows the service-down message', async () => {
    const result = firstValueFrom(service.fetchPlayerData(UID)).catch(e => e);
    http.expectOne(() => true).flush('<html>captive portal</html>');

    expect((await result).message).toBe(UID_IMPORT_MESSAGES.serviceDown);
  });

  it('a UID with letters is refused before any request', async () => {
    const error = await firstValueFrom(service.fetchPlayerData('12ab')).catch(e => e);

    expect(error.message).toBe(UID_IMPORT_MESSAGES.badUid);
    http.expectNone(() => true);
  });

  it('a profile that cannot be read says so instead of blaming the UID', async () => {
    const result = firstValueFrom(service.fetchPlayerData(UID)).catch(e => e);
    // Passes the profile check, but AvatarList is not a list, so reading it throws
    http.expectOne(() => true).flush({ PlayerInfo: { ShowcaseDetail: { AvatarList: 42 } } });

    expect((await result).message).toBe(UID_IMPORT_MESSAGES.unreadable);
  });
});
