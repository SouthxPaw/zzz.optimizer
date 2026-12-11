import { NgIcon, provideIcons } from '@ng-icons/core';
import { phosphorArrowLeftBold } from '@ng-icons/phosphor-icons/bold';
import { Component, ChangeDetectionStrategy } from '@angular/core';
import { RouterLink } from '@angular/router';

@Component({
  selector: 'app-privacy-policy',
  imports: [NgIcon, RouterLink],
  viewProviders: [provideIcons({ phosphorArrowLeftBold })],
  templateUrl: './privacy-policy.component.html',
  styleUrl: './privacy-policy.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class PrivacyPolicyComponent {
}
