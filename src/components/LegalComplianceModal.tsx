import { Check, Copy, ExternalLink, Mail, Phone, X } from 'lucide-react';
import { useEffect, useState } from 'react';

export type LegalDocSection = 'terms' | 'privacy' | 'responsible' | 'contact';

interface LegalComplianceModalProps {
  activeSection: LegalDocSection | null;
  onSelectSection: (section: LegalDocSection) => void;
  onClose: () => void;
}

const SECTION_TABS: Array<{ key: LegalDocSection; label: string }> = [
  { key: 'terms', label: 'Terms of Service' },
  { key: 'privacy', label: 'Privacy Policy' },
  { key: 'responsible', label: 'Responsible Gaming' },
  { key: 'contact', label: 'Contact & Affiliates' },
];

const COMPANY_EMAILS = [
  {
    address: 'support@dvkbets.com',
    role: 'Customer Support & Technical Inquiries',
    scope:
      'General customer service, account troubleshooting, platform questions, account removal requests, and technical bug reports.',
  },
  {
    address: 'legal@dvkbets.com',
    role: 'Legal & Privacy Compliance',
    scope:
      'Privacy policy inquiries (GDPR/CCPA data deletion requests), Terms of Service disputes, DMCA notices, and formal legal correspondence.',
  },
  {
    address: 'affiliates@dvkbets.com',
    role: 'Affiliates & Business Partners',
    scope:
      'Affiliate marketing inquiries, sportsbook partnerships, sponsorships, media/PR requests, and B2B vendor communications.',
  },
];

export function LegalComplianceModal({
  activeSection,
  onSelectSection,
  onClose,
}: LegalComplianceModalProps) {
  const [copiedEmail, setCopiedEmail] = useState<string | null>(null);

  useEffect(() => {
    if (!activeSection) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeSection, onClose]);

  if (!activeSection) return null;

  const handleCopyEmail = async (email: string) => {
    try {
      await navigator.clipboard.writeText(email);
      setCopiedEmail(email);
      window.setTimeout(() => {
        setCopiedEmail((prev) => (prev === email ? null : prev));
      }, 2000);
    } catch {
      // Ignore clipboard failures gracefully
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end lg:items-stretch lg:justify-end bg-black/50 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="DVKbets Legal, Privacy and Contact Information"
      onClick={onClose}
    >
      <div
        className="w-full lg:max-w-2xl bg-white dark:bg-[#06080D] rounded-t-3xl lg:rounded-none lg:border-l border-t lg:border-t-0 border-stone-200 dark:border-white/[0.08] max-h-[92vh] lg:max-h-full lg:h-full flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Mobile grab handle */}
        <div className="lg:hidden pt-3 pb-1 flex justify-center shrink-0">
          <div className="w-10 h-1.5 rounded-full bg-stone-300 dark:bg-zinc-700" />
        </div>

        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 sm:px-6 pt-3 pb-3 border-b border-stone-200 dark:border-white/[0.08] shrink-0">
          <div className="min-w-0">
            <p className="text-[11px] font-mono uppercase tracking-wider text-stone-500 dark:text-zinc-400">
              DVKbets™ · Legal &amp; Compliance
            </p>
            <h2 className="font-display text-lg font-bold text-stone-950 dark:text-white truncate">
              {SECTION_TABS.find((t) => t.key === activeSection)?.label}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close legal and compliance viewer"
            className="min-h-[40px] min-w-[40px] -mr-1.5 inline-flex items-center justify-center rounded-lg text-stone-500 hover:text-stone-900 dark:text-zinc-400 dark:hover:text-white hover:bg-stone-100 dark:hover:bg-white/[0.06] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:focus-visible:ring-[#B8FF01]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Section Tabs */}
        <div
          role="tablist"
          aria-label="Compliance documents"
          className="flex items-center gap-5 px-5 sm:px-6 border-b border-stone-200 dark:border-white/[0.08] overflow-x-auto no-scrollbar shrink-0 bg-stone-50/70 dark:bg-[#0E131F]"
        >
          {SECTION_TABS.map((tab) => {
            const active = activeSection === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onSelectSection(tab.key)}
                className={`py-3 text-xs font-medium whitespace-nowrap shrink-0 border-b-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:focus-visible:ring-[#B8FF01] ${
                  active
                    ? 'border-emerald-600 dark:border-[#B8FF01] text-stone-950 dark:text-white'
                    : 'border-transparent text-stone-500 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-zinc-100'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Scrollable Document Body */}
        <div className="flex-1 overflow-y-auto px-5 sm:px-6 py-6 space-y-6 pb-safe text-sm leading-relaxed text-stone-700 dark:text-zinc-300">
          {activeSection === 'terms' && (
            <article className="space-y-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2 pb-3 border-b border-stone-200/80 dark:border-white/[0.08]">
                <h3 className="font-display text-xl font-bold text-stone-950 dark:text-zinc-50">
                  Terms of Service
                </h3>
                <span className="text-xs font-mono tabular-nums text-stone-500 dark:text-zinc-400">
                  Last Updated: November 22, 2026
                </span>
              </div>

              <section className="space-y-1.5">
                <h4 className="font-semibold text-stone-950 dark:text-zinc-100">
                  1. Acceptance of Terms
                </h4>
                <p>
                  Welcome to DVKbets.com (&ldquo;DVKbets,&rdquo; &ldquo;we,&rdquo; &ldquo;us,&rdquo;
                  or &ldquo;our&rdquo;). By accessing or using our website, mobile applications, and
                  related services (collectively, the &ldquo;Service&rdquo;), you agree to be bound
                  by these Terms of Service (&ldquo;Terms&rdquo;). If you do not agree to these
                  Terms, do not access or use the Service.
                </p>
              </section>

              <section className="space-y-1.5">
                <h4 className="font-semibold text-stone-950 dark:text-zinc-100">
                  2. Eligibility and Jurisdiction
                </h4>
                <p>
                  You must be at least 18 years of age (or 21 years of age, depending on the legal
                  gambling/gaming age in your jurisdiction) to use the Service. By using
                  DVKbets.com, you represent and warrant that:
                </p>
                <ul className="list-disc pl-5 space-y-1">
                  <li>(a) You meet the minimum legal age requirement in your jurisdiction;</li>
                  <li>
                    (b) Accessing sports betting information and analytics is legal in your physical
                    location; and
                  </li>
                  <li>
                    (c) You are acting on your own behalf and not on behalf of any third party.
                  </li>
                </ul>
              </section>

              <section className="space-y-1.5">
                <h4 className="font-semibold text-stone-950 dark:text-zinc-100">
                  3. Account Registration and Security
                </h4>
                <p>
                  To access certain features, you may be required to register for an account. You
                  agree to provide accurate, current, and complete information. You are solely
                  responsible for maintaining the confidentiality of your login credentials and for
                  all activities that occur under your account. Notify us immediately at{' '}
                  <a
                    href="mailto:support@dvkbets.com"
                    className="font-mono text-xs text-emerald-700 dark:text-emerald-400 underline underline-offset-2 hover:text-emerald-800 dark:hover:text-emerald-300"
                  >
                    support@dvkbets.com
                  </a>{' '}
                  if you suspect unauthorized access.
                </p>
              </section>

              <section className="space-y-1.5">
                <h4 className="font-semibold text-stone-950 dark:text-zinc-100">
                  4. Prohibited Conduct
                </h4>
                <p>You agree not to:</p>
                <ul className="list-disc pl-5 space-y-1">
                  <li>
                    Use bots, automated scripts, scrapers, or unauthorized third-party software to
                    extract data, AI models, or picks from the Service;
                  </li>
                  <li>
                    Resell, redistribute, or commercially exploit our AI-derived picks or
                    proprietary analytics without prior written consent;
                  </li>
                  <li>Exploit bugs, glitches, or vulnerabilities in the platform;</li>
                  <li>
                    Create multiple accounts (&ldquo;multi-accounting&rdquo;) to abuse free trials
                    or promotional access.
                  </li>
                </ul>
              </section>

              <section className="space-y-1.5">
                <h4 className="font-semibold text-stone-950 dark:text-zinc-100">
                  5. Informational Purposes Only &amp; No Wagering
                </h4>
                <p>
                  DVKbets.com is strictly an informational, statistical, and entertainment platform
                  providing AI-derived sports insights, analytics, and picks. DVKbets.com is NOT a
                  sportsbook, casino, or gambling operator. We do not accept wagers, hold user
                  funds, process financial betting transactions, or facilitate payouts.
                </p>
                <p>
                  All AI-generated projections, DVK Conviction Index scores, and Intelligence Reports
                  are informational analytics only (not a sportsbook or financial advice). Past
                  performance or algorithmic calibration accuracy do not assure future results. Any
                  decisions you make on third-party platforms are made entirely at your own risk.
                </p>
              </section>

              <section className="space-y-1.5">
                <h4 className="font-semibold text-stone-950 dark:text-zinc-100">
                  6. Intellectual Property
                </h4>
                <p>
                  All content, AI models, algorithms, trademarks, logos, software, and graphics on
                  DVKbets.com are the exclusive property of DVKbets or its licensors and are
                  protected by intellectual property laws.
                </p>
              </section>

              <section className="space-y-1.5">
                <h4 className="font-semibold text-stone-950 dark:text-zinc-100">
                  7. Disclaimer of Warranties &amp; Limitation of Liability
                </h4>
                <p className="text-xs leading-relaxed text-stone-600 dark:text-zinc-400">
                  THE SERVICE AND ALL AI-DERIVED INSIGHTS ARE PROVIDED ON AN &ldquo;AS IS&rdquo; AND
                  &ldquo;AS AVAILABLE&rdquo; BASIS WITHOUT WARRANTIES OF ANY KIND, EXPRESS OR
                  IMPLIED. DVKBETS DOES NOT WARRANT THE ACCURACY, COMPLETENESS, OR PROFITABILITY OF
                  ANY PICKS OR DATA. TO THE MAXIMUM EXTENT PERMITTED BY LAW, DVKBETS SHALL NOT BE
                  LIABLE FOR ANY INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, OR PUNITIVE DAMAGES,
                  OR ANY FINANCIAL OR WAGERING LOSSES ARISING OUT OF YOUR USE OF THE SERVICE.
                </p>
              </section>

              <section className="space-y-1.5">
                <h4 className="font-semibold text-stone-950 dark:text-zinc-100">
                  8. Modifications to Terms
                </h4>
                <p>
                  We reserve the right to modify these Terms at any time. Continued use of the
                  Service after changes are posted constitutes acceptance of the revised Terms.
                </p>
              </section>

              <section className="space-y-1.5">
                <h4 className="font-semibold text-stone-950 dark:text-zinc-100">
                  9. Contact Information
                </h4>
                <p>
                  For questions regarding these Terms, contact us at:{' '}
                  <a
                    href="mailto:legal@dvkbets.com"
                    className="font-mono text-xs text-emerald-700 dark:text-emerald-400 underline underline-offset-2 hover:text-emerald-800 dark:hover:text-emerald-300"
                  >
                    legal@dvkbets.com
                  </a>
                </p>
              </section>
            </article>
          )}

          {activeSection === 'privacy' && (
            <article className="space-y-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2 pb-3 border-b border-stone-200/80 dark:border-white/[0.08]">
                <h3 className="font-display text-xl font-bold text-stone-950 dark:text-zinc-50">
                  Privacy Policy
                </h3>
                <span className="text-xs font-mono tabular-nums text-stone-500 dark:text-zinc-400">
                  Last Updated: November 22, 2026
                </span>
              </div>

              <section className="space-y-1.5">
                <h4 className="font-semibold text-stone-950 dark:text-zinc-100">1. Overview</h4>
                <p>
                  DVKbets.com (&ldquo;we,&rdquo; &ldquo;us,&rdquo; or &ldquo;our&rdquo;) respects
                  your privacy and is committed to protecting your personal data. This Privacy
                  Policy explains how we collect, use, disclose, and safeguard your information when
                  you visit DVKbets.com.
                </p>
              </section>

              <section className="space-y-1.5">
                <h4 className="font-semibold text-stone-950 dark:text-zinc-100">
                  2. Information We Collect
                </h4>
                <p>We may collect the following categories of information:</p>
                <ul className="list-disc pl-5 space-y-1">
                  <li>
                    <strong className="text-stone-900 dark:text-zinc-100">
                      Account Information:
                    </strong>{' '}
                    Name, email address, username, and date of birth (for age verification).
                  </li>
                  <li>
                    <strong className="text-stone-900 dark:text-zinc-100">
                      Technical &amp; Usage Data:
                    </strong>{' '}
                    IP address, general location data, browser type, device identifiers, pages
                    viewed, and session logs.
                  </li>
                  <li>
                    <strong className="text-stone-900 dark:text-zinc-100">
                      Cookies &amp; Tracking:
                    </strong>{' '}
                    We use cookies and similar technologies to maintain sessions, remember
                    preferences, and analyze site traffic.
                  </li>
                </ul>
              </section>

              <section className="space-y-1.5">
                <h4 className="font-semibold text-stone-950 dark:text-zinc-100">
                  3. How We Use Your Information
                </h4>
                <p>We use collected data to:</p>
                <ul className="list-disc pl-5 space-y-1">
                  <li>Provide, operate, and improve the Service and our AI analytics models;</li>
                  <li>Verify your age eligibility;</li>
                  <li>Respond to customer support inquiries and send service updates;</li>
                  <li>Detect and prevent unauthorized scraping, fraud, and security breaches;</li>
                  <li>Comply with applicable legal obligations.</li>
                </ul>
              </section>

              <section className="space-y-1.5">
                <h4 className="font-semibold text-stone-950 dark:text-zinc-100">
                  4. Sharing of Information
                </h4>
                <p>We do not sell your personal information. We may share your data with:</p>
                <ul className="list-disc pl-5 space-y-1">
                  <li>
                    <strong className="text-stone-900 dark:text-zinc-100">
                      Service Providers:
                    </strong>{' '}
                    Cloud hosting providers, authentication services, and analytics partners bound
                    by confidentiality;
                  </li>
                  <li>
                    <strong className="text-stone-900 dark:text-zinc-100">
                      Legal Authorities:
                    </strong>{' '}
                    When required by law, subpoena, or to protect the rights, property, and safety
                    of DVKbets and our users.
                  </li>
                </ul>
              </section>

              <section className="space-y-1.5">
                <h4 className="font-semibold text-stone-950 dark:text-zinc-100">
                  5. Data Security and Retention
                </h4>
                <p>
                  We implement industry-standard encryption (SSL/TLS) and access controls to protect
                  your personal data. We retain your data only for as long as necessary to fulfill
                  the purposes outlined in this policy or as required by law.
                </p>
              </section>

              <section className="space-y-1.5">
                <h4 className="font-semibold text-stone-950 dark:text-zinc-100">
                  6. Your Privacy Rights
                </h4>
                <p>
                  Depending on your location (such as California under CCPA/CPRA or the EEA under
                  GDPR), you may have the right to access, correct, or request deletion of your
                  personal data, or opt out of certain data processing. To exercise these rights,
                  email us at{' '}
                  <a
                    href="mailto:legal@dvkbets.com"
                    className="font-mono text-xs text-emerald-700 dark:text-emerald-400 underline underline-offset-2 hover:text-emerald-800 dark:hover:text-emerald-300"
                  >
                    legal@dvkbets.com
                  </a>
                  .
                </p>
              </section>

              <section className="space-y-1.5">
                <h4 className="font-semibold text-stone-950 dark:text-zinc-100">
                  7. Children&apos;s Privacy
                </h4>
                <p>
                  DVKbets.com is strictly for adults (18+/21+). We do not knowingly collect data
                  from minors. If we discover an account belongs to a minor, it will be terminated
                  immediately and all associated data deleted.
                </p>
              </section>

              <section className="space-y-1.5">
                <h4 className="font-semibold text-stone-950 dark:text-zinc-100">8. Contact Us</h4>
                <p>
                  For privacy-related inquiries, contact us at:{' '}
                  <a
                    href="mailto:legal@dvkbets.com"
                    className="font-mono text-xs text-emerald-700 dark:text-emerald-400 underline underline-offset-2 hover:text-emerald-800 dark:hover:text-emerald-300"
                  >
                    legal@dvkbets.com
                  </a>
                </p>
              </section>
            </article>
          )}

          {activeSection === 'responsible' && (
            <article className="space-y-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2 pb-3 border-b border-stone-200/80 dark:border-white/[0.08]">
                <h3 className="font-display text-xl font-bold text-stone-950 dark:text-zinc-50">
                  Responsible Gaming &amp; Disclaimer Policy
                </h3>
                <span className="text-xs font-mono tabular-nums text-stone-500 dark:text-zinc-400">
                  Last Updated: November 22, 2026
                </span>
              </div>

              <section className="space-y-1.5">
                <h4 className="font-semibold text-stone-950 dark:text-zinc-100">
                  1. Our Commitment
                </h4>
                <p>
                  At DVKbets.com, we are committed to promoting responsible gaming. While
                  DVKbets.com does not accept wagers or handle funds, we recognize that our
                  AI-derived insights and sports analytics may be used by individuals who
                  participate in sports betting elsewhere. Sports wagering should always be viewed as
                  a form of entertainment, never as a predictable way to generate income.
                </p>
              </section>

              <section className="space-y-1.5">
                <h4 className="font-semibold text-stone-950 dark:text-zinc-100">
                  2. Informational Analytics Only — No Assured Outcomes
                </h4>
                <p>
                  Sports outcomes are inherently unpredictable. No AI model, Research Credit,
                  DVK Conviction Index tier, or analytical Intelligence Report can assure results.
                  Informational analytics only (not a sportsbook or financial advice). Never wager
                  money you cannot afford to lose, and never chase losses.
                </p>
              </section>

              <section className="space-y-1.5">
                <h4 className="font-semibold text-stone-950 dark:text-zinc-100">
                  3. Affiliate Disclosure (If Applicable)
                </h4>
                <p>
                  DVKbets.com may contain links to third-party sportsbooks, DFS operators, or
                  partners. We may receive compensation if you click on or sign up through these
                  links. We are not responsible for the terms, privacy practices, or operations of
                  any third-party websites.
                </p>
              </section>

              <section className="space-y-1.5">
                <h4 className="font-semibold text-stone-950 dark:text-zinc-100">
                  4. Underage Gaming Prevention
                </h4>
                <p>
                  Our content is intended strictly for adults aged 18+ (or 21+ where required by
                  law). We encourage parents and guardians to use internet filtering software (such
                  as Net Nanny or CyberPatrol) to restrict minors from accessing sports betting
                  content.
                </p>
              </section>

              <section className="space-y-3">
                <h4 className="font-semibold text-stone-950 dark:text-zinc-100">5. Getting Help</h4>
                <p>
                  If you or someone you know is struggling with problem gambling, confidential, free
                  help is available 24/7:
                </p>
                <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] bg-stone-50/70 dark:bg-[#0E131F] divide-y divide-stone-200/80 dark:divide-white/[0.08] text-xs">
                  <div className="p-3.5 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold text-stone-900 dark:text-zinc-100">
                        National Council on Problem Gambling (US)
                      </div>
                      <div className="text-stone-600 dark:text-zinc-400 mt-0.5">
                        Call or text 24/7 confidential helpline
                      </div>
                    </div>
                    <div className="flex items-center gap-3 font-mono tabular-nums">
                      <a
                        href="tel:18005224700"
                        className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                      >
                        <Phone className="w-3.5 h-3.5" />
                        <span>1-800-522-4700</span>
                      </a>
                      <a
                        href="https://www.ncpgambling.org"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-stone-600 dark:text-zinc-400 hover:text-stone-950 dark:hover:text-zinc-100 hover:underline"
                      >
                        <span>ncpgambling.org</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  </div>
                  <div className="p-3.5 flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-stone-900 dark:text-zinc-100">
                      Gamblers Anonymous
                    </span>
                    <a
                      href="https://www.gamblersanonymous.org"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-mono text-emerald-700 dark:text-emerald-400 hover:underline"
                    >
                      <span>www.gamblersanonymous.org</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                  <div className="p-3.5 flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-stone-900 dark:text-zinc-100">
                      GamCare (UK / International)
                    </span>
                    <a
                      href="https://www.gamcare.org.uk"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-mono text-emerald-700 dark:text-emerald-400 hover:underline"
                    >
                      <span>www.gamcare.org.uk</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                  <div className="p-3.5 flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-stone-900 dark:text-zinc-100">
                      BeGambleAware
                    </span>
                    <a
                      href="https://www.begambleaware.org"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-mono text-emerald-700 dark:text-emerald-400 hover:underline"
                    >
                      <span>www.begambleaware.org</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                </div>
                <p className="text-xs text-stone-600 dark:text-zinc-400">
                  For general inquiries or account removal requests, contact:{' '}
                  <a
                    href="mailto:support@dvkbets.com"
                    className="font-mono text-emerald-700 dark:text-emerald-400 underline underline-offset-2 hover:text-emerald-800 dark:hover:text-emerald-300"
                  >
                    support@dvkbets.com
                  </a>
                </p>
              </section>
            </article>
          )}

          {activeSection === 'contact' && (
            <article className="space-y-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2 pb-3 border-b border-stone-200/80 dark:border-white/[0.08]">
                <h3 className="font-display text-xl font-bold text-stone-950 dark:text-white">
                  Contact &amp; Business Partners
                </h3>
                <span className="text-xs font-mono text-stone-500 dark:text-zinc-400">
                  DVKbets™ Directory
                </span>
              </div>

              <p className="text-sm text-stone-600 dark:text-zinc-400">
                Reach the appropriate DVKbets.com team directly using our dedicated domain addresses
                for support, legal compliance, or affiliate and partnership inquiries.
              </p>

              <div className="rounded-2xl border border-stone-200 dark:border-white/[0.08] divide-y divide-stone-200/80 dark:divide-white/[0.08] bg-stone-50/40 dark:bg-[#0E131F]">
                {COMPANY_EMAILS.map((entry) => {
                  const isCopied = copiedEmail === entry.address;
                  return (
                    <div key={entry.address} className="p-4 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-xs font-medium text-stone-500 dark:text-zinc-400">
                            {entry.role}
                          </div>
                          <a
                            href={`mailto:${entry.address}`}
                            className="inline-flex items-center gap-1.5 font-mono text-sm font-semibold text-stone-950 dark:text-zinc-50 hover:text-emerald-700 dark:hover:text-emerald-400 transition-colors mt-0.5"
                          >
                            <Mail className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" />
                            <span>{entry.address}</span>
                          </a>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleCopyEmail(entry.address)}
                            className="min-h-[36px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-stone-200 dark:border-white/15 bg-white dark:bg-[#06080D] text-xs font-medium text-stone-700 dark:text-zinc-300 hover:bg-stone-100 dark:hover:border-white/30 transition-colors whitespace-nowrap"
                          >
                            {isCopied ? (
                              <>
                                <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                                <span>Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3.5 h-3.5" />
                                <span>Copy</span>
                              </>
                            )}
                          </button>
                          <a
                            href={`mailto:${entry.address}`}
                            className="min-h-[36px] inline-flex items-center px-3 py-1 rounded-lg bg-stone-900 dark:bg-white text-white dark:text-[#06080D] text-xs font-semibold hover:bg-stone-800 dark:hover:bg-zinc-200 transition-colors whitespace-nowrap"
                          >
                            Email
                          </a>
                        </div>
                      </div>
                      <p className="text-xs text-stone-600 dark:text-zinc-400 leading-relaxed">
                        {entry.scope}
                      </p>
                    </div>
                  );
                })}
              </div>

              <div className="pt-2 text-xs text-stone-500 dark:text-zinc-400 space-y-1">
                <p>
                  DVKbets.com is strictly an informational, statistical, and entertainment analytics
                  platform for adults aged 18+ (or 21+ where required by law). We do not accept
                  wagers or process betting transactions.
                </p>
              </div>
            </article>
          )}

          {/* Quiet Editorial Footer Note inside Viewer */}
          <div className="pt-4 border-t border-stone-200/80 dark:border-white/[0.08] text-[11px] leading-relaxed text-stone-500 dark:text-zinc-500 space-y-1">
            <p>
              © 2026 DVKbets™ · Informational purposes only · Not a sportsbook · 18+ (21+ where
              required).
            </p>
            <p>
              Disclaimer: These documents are standard templates provided for informational purposes
              only and do not constitute formal legal advice. Consult a qualified attorney in your
              jurisdiction to review and customize policies for your specific business model.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
