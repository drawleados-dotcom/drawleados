import React, { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';

const COMPANY = 'Drawlead';
const PRODUCT = 'Drawlead OS';
const CONTACT_EMAIL = 'admin@drawlead.com';
const ADDRESS = '96, Canal Bank Rd, CIT Nagar West, CIT Nagar, Chennai, Tamil Nadu 600035, India';
const EFFECTIVE_DATE = '2 December 2026';

const PRIVACY_SECTIONS = [
  {
    title: 'Who we are',
    body: [
      `${PRODUCT} (os.drawlead.com) is the internal business platform operated by ${COMPANY}, ${ADDRESS}. It is used by Drawlead employees, administrators and, where invited, our clients through the client portal. This policy explains what information ${PRODUCT} collects, how it is used and the choices you have.`,
    ],
  },
  {
    title: 'Information we collect',
    list: [
      'Account details: name, work email, role, designation, department and a password, which is stored only as a one-way (bcrypt) hash. Optional two-factor authentication secrets are stored to verify your codes.',
      'Employment and HR records: attendance (clock-in/out, breaks, work mode), leave and permission requests, employee profile and joining details, payroll and payslip information, and documents you or HR upload.',
      'Work data: projects, tasks, time tracking, meetings, notes, leads, clients, quotations, invoices, expenses and other records created while using the platform.',
      'Information from connected services, only when you choose to connect them (see "Connected third-party services").',
      'Technical data: your session token (kept in your browser\'s local storage, and as a secure cookie for Google sign-in), push-notification subscriptions if you enable them, and basic usage data described under "Analytics".',
    ],
  },
  {
    title: 'How we use information',
    list: [
      'To run the platform: sign-in, access control, task and project management, HR, payroll, finance and client reporting.',
      'To send service messages such as password resets, approvals, reminders and notifications by email or browser push.',
      'To provide optional AI-assisted features, where the text you submit to that feature is processed by an AI model to generate a response.',
      'To keep the platform secure, investigate problems and meet legal, tax and employment-record obligations.',
    ],
    after: 'We do not sell personal information and we do not use it for third-party advertising.',
  },
  {
    title: 'Connected third-party services',
    body: [
      'Some features let you connect an external account. Connecting is optional, you can disconnect at any time from within the platform, and we request only the access the feature needs:',
    ],
    list: [
      'Google Calendar (view and edit events, and your email address): to show and create meetings from Drawlead OS.',
      'Google Sheets (read-only, plus your basic profile and email): to import lead rows from a sheet you choose. We never modify your spreadsheets.',
      'Google sign-in: to identify you by your Google account email.',
      'LinkedIn (basic profile and posting on your behalf): only for the LinkedIn features you use.',
      'Notion and advertising platforms such as Meta: to import project and campaign reporting data you connect.',
    ],
    after: 'Access tokens for these services are stored on our servers and used only to provide the feature you connected.',
  },
  {
    title: 'Google user data',
    body: [
      `${PRODUCT}'s use and transfer of information received from Google APIs adheres to the Google API Services User Data Policy, including the Limited Use requirements. Google user data is used only to provide the user-facing features described above, is not used for advertising, is not sold, and is not used to train AI models. People do not read it except with your permission, for security purposes, or where required by law.`,
    ],
  },
  {
    title: 'Service providers',
    body: [
      'We share information only with providers that help us run the platform, and only as needed for that purpose:',
    ],
    list: [
      'Hosting and database on our own cloud server (VPS).',
      'Resend, for sending email.',
      'An AI model provider, accessed through the Emergent integration gateway, for optional AI features.',
      'Your browser\'s push service, if you turn on notifications.',
      'PostHog, for product analytics (see below).',
    ],
    after: 'We may also disclose information if required by law, to protect our rights or users\' safety, or as part of a business transfer.',
  },
  {
    title: 'Analytics',
    body: [
      'The platform loads PostHog product analytics, which can record how pages are used, including session recordings of in-app activity, to help diagnose problems and improve the product.',
    ],
  },
  {
    title: 'Data retention',
    body: [
      'We keep information for as long as your account is active and afterwards as long as needed for the purposes above, including statutory employment, payroll and tax record-keeping. When an employee is relieved, their account is deactivated and can no longer sign in, while their employment records are retained as required.',
    ],
  },
  {
    title: 'Security',
    body: [
      'Data is transferred over HTTPS, passwords are hashed, two-factor authentication is available, and access inside the platform is restricted by role. No system is perfectly secure, so please keep your password private and tell us immediately if you suspect misuse.',
    ],
  },
  {
    title: 'Your choices and rights',
    body: [
      `You can view much of your own information in your profile, disconnect connected services at any time, and turn off push notifications in your browser. To request access to, correction of or deletion of your personal information, or to raise a privacy concern, email ${CONTACT_EMAIL}; deletion steps are at os.drawlead.com/data-deletion. Some records cannot be deleted while we are legally required to keep them. These rights apply under India's Digital Personal Data Protection Act, 2023 and other applicable law.`,
    ],
  },
  {
    title: 'Changes to this policy',
    body: [
      'We may update this policy. The effective date at the top shows when it last changed, and material changes will be communicated within the platform.',
    ],
  },
  {
    title: 'Contact',
    body: [`${COMPANY}, ${ADDRESS}. Email: ${CONTACT_EMAIL}.`],
  },
];

const TERMS_SECTIONS = [
  {
    title: 'Acceptance',
    body: [
      `These Terms and Conditions govern your use of ${PRODUCT} (os.drawlead.com), operated by ${COMPANY}, ${ADDRESS}. By signing in or using the platform you agree to these terms and to our Privacy Policy. If you do not agree, do not use the platform.`,
    ],
  },
  {
    title: 'Who may use the platform',
    body: [
      `${PRODUCT} is a private business system. Accounts are created by ${COMPANY} administrators for employees, and client-portal access is given to invited clients. Access is a permission granted by ${COMPANY}, not a public service, and may be limited, changed or withdrawn at any time.`,
    ],
  },
  {
    title: 'Your account',
    list: [
      'Keep your password and any two-factor codes confidential, and do not share your account.',
      'You are responsible for activity under your account. Tell an administrator immediately if you suspect unauthorised use.',
      'Accounts of people who leave the company, or whose access is withdrawn, are deactivated and can no longer sign in.',
    ],
  },
  {
    title: 'Acceptable use',
    body: ['You agree not to:'],
    list: [
      'Access data, modules or accounts you are not authorised to use, or try to bypass security or role restrictions.',
      'Enter false information, including attendance, time, leave or expense records.',
      'Copy, export or share company, client or employee information outside its business purpose or without authorisation.',
      'Upload malicious code, overload the service, or use it for anything unlawful.',
    ],
  },
  {
    title: 'Records and company policies',
    body: [
      'Attendance, time tracking, leave, payroll and approval records kept in the platform are used for HR and payroll purposes. Your use of these features is also governed by your employment terms and company HR policies; if they conflict with these terms, your employment terms prevail.',
    ],
  },
  {
    title: 'Confidentiality and ownership',
    body: [
      `The platform, its software and all business data in it (including client, project, financial and employee records) belong to ${COMPANY} or its clients. Work you create in the course of your role is handled under your employment or engagement terms. You must keep confidential information confidential during and after your use of the platform.`,
    ],
  },
  {
    title: 'Connected services',
    body: [
      'If you connect a third-party account such as Google or LinkedIn, your use of that service is also subject to its own terms. You may disconnect it at any time.',
    ],
  },
  {
    title: 'Availability and changes',
    body: [
      `We aim to keep the platform available and accurate, but it is provided "as is" and may be interrupted for maintenance, updates or reasons outside our control. We may add, change or remove features at any time.`,
    ],
  },
  {
    title: 'Limitation of liability',
    body: [
      `To the extent permitted by law, ${COMPANY} is not liable for indirect or consequential losses arising from use of, or inability to use, the platform. Nothing in these terms limits any liability that cannot be limited under applicable law.`,
    ],
  },
  {
    title: 'Suspension and termination',
    body: [
      `${COMPANY} may suspend or end access for any breach of these terms, at the end of employment or engagement, or to protect the platform and its users.`,
    ],
  },
  {
    title: 'Governing law',
    body: [
      'These terms are governed by the laws of India. The courts at Chennai, Tamil Nadu have exclusive jurisdiction over any dispute arising from them.',
    ],
  },
  {
    title: 'Changes to these terms',
    body: [
      'We may update these terms. The effective date at the top shows when they last changed, and continued use after a change means you accept the updated terms.',
    ],
  },
  {
    title: 'Contact',
    body: [`${COMPANY}, ${ADDRESS}. Email: ${CONTACT_EMAIL}.`],
  },
];

const DELETION_SECTIONS = [
  {
    title: 'How to request deletion',
    body: [
      `To delete the personal data ${PRODUCT} holds about you, email ${CONTACT_EMAIL} from the email address linked to your account, with the subject "Data deletion request". Include your full name and, if you are a client, your company name. If you cannot use that address, tell us in the email and we will verify your identity another way.`,
      'We confirm receipt, verify the request, and complete the deletion within 30 days, then email you to confirm what was deleted.',
    ],
  },
  {
    title: 'What we delete',
    list: [
      'Your account and profile details, and your sign-in and two-factor authentication data.',
      'Access tokens and data imported from services you connected, such as Google, Facebook / Meta, LinkedIn or Notion.',
      'Push-notification subscriptions, and other personal data not covered by the next section.',
    ],
  },
  {
    title: 'What we may need to keep',
    body: [
      'Some records must be kept by law even after a deletion request, such as payroll, payslip, tax, invoice and statutory employment records. These are kept only for as long as the law requires, are not used for any other purpose, and are deleted once that period ends. Business records you created for clients may be kept with your personal details removed.',
    ],
  },
  {
    title: 'Remove access from connected apps',
    body: ['You can also stop sharing data with us straight away from the other service:'],
    list: [
      'Facebook: Settings & privacy → Settings → Apps and websites → remove Drawlead OS.',
      'Google: myaccount.google.com/permissions → Drawlead OS → Remove access.',
      'LinkedIn: Settings → Data privacy → Permitted services → remove Drawlead OS.',
    ],
    after: 'Removing access stops new data reaching us. To also delete what was already imported, send the email request above.',
  },
  {
    title: 'Contact',
    body: [`${COMPANY}, ${ADDRESS}. Email: ${CONTACT_EMAIL}.`],
  },
];

const PAGES = {
  privacy: { title: 'Privacy Policy', sections: PRIVACY_SECTIONS, other: { to: '/terms-and-conditions', label: 'Terms & Conditions' } },
  deletion: { title: 'User Data Deletion', sections: DELETION_SECTIONS, other: { to: '/privacy-policy', label: 'Privacy Policy' } },
  terms: { title: 'Terms & Conditions', sections: TERMS_SECTIONS, other: { to: '/privacy-policy', label: 'Privacy Policy' } },
};

export default function LegalPage({ kind }) {
  const page = PAGES[kind];

  useEffect(() => {
    document.title = `${page.title} | ${PRODUCT}`;
    window.scrollTo(0, 0);
    return () => { document.title = PRODUCT; };
  }, [page.title]);

  return (
    <div className="min-h-screen px-4 py-10 sm:py-14" style={{ background: 'linear-gradient(135deg, #09090b 0%, #18181b 100%)' }}>
      <div className="mx-auto w-full max-w-3xl">
        <Link to="/login" className="inline-flex items-center gap-1.5 text-sm text-[#a1a1aa] hover:text-[#fafafa] transition-colors mb-6">
          <ArrowLeft className="h-4 w-4" /> Back to sign in
        </Link>

        <article className="bg-[#18181b] border border-[#27272a] rounded-2xl p-6 sm:p-10 shadow-2xl" data-testid={`legal-page-${kind}`}>
          <p className="text-sm font-semibold mb-2" style={{ fontFamily: 'Plus Jakarta Sans' }}>
            <span className="bg-gradient-to-r from-[#6366f1] to-[#8b5cf6] bg-clip-text text-transparent">{PRODUCT}</span>
          </p>
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-[#fafafa] mb-2" style={{ fontFamily: 'Plus Jakarta Sans' }}>
            {page.title}
          </h1>
          <p className="text-sm text-[#a1a1aa] mb-8">Effective date: {EFFECTIVE_DATE}</p>

          <div className="space-y-8">
            {page.sections.map((s, i) => (
              <section key={s.title}>
                <h2 className="text-lg font-semibold text-[#fafafa] mb-3">{i + 1}. {s.title}</h2>
                {(s.body || []).map((p, j) => (
                  <p key={j} className="text-[15px] leading-7 text-[#d4d4d8] mb-3">{p}</p>
                ))}
                {s.list && (
                  <ul className="list-disc pl-5 space-y-2 mb-3">
                    {s.list.map((item, j) => (
                      <li key={j} className="text-[15px] leading-7 text-[#d4d4d8]">{item}</li>
                    ))}
                  </ul>
                )}
                {s.after && <p className="text-[15px] leading-7 text-[#d4d4d8]">{s.after}</p>}
              </section>
            ))}
          </div>
        </article>

        <p className="text-center text-xs text-[#71717a] mt-6">
          © {new Date().getFullYear()} {COMPANY} · <Link to={page.other.to} className="hover:text-[#a1a1aa] underline underline-offset-2">{page.other.label}</Link>
        </p>
      </div>
    </div>
  );
}
