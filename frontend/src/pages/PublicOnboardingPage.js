import React from 'react';
import { useParams } from 'react-router-dom';
import { UserCheck } from 'lucide-react';
import MultiStepPublicForm, { API_BASE } from '../components/shared/MultiStepPublicForm';

// Employee onboarding form (/onboarding/:token) — new joiners are never logged in.
const PublicOnboardingPage = () => {
  const { token } = useParams();
  return (
    <MultiStepPublicForm
      fetchUrl={`${API_BASE}/recruitment/public/onboarding/${token}`}
      submitUrl={`${API_BASE}/recruitment/public/onboarding/${token}`}
      eyebrow="Drawlead · Employee onboarding"
      icon={UserCheck}
      subtitleFor={() => 'Welcome to the team'}
      notFoundTitle="Onboarding link not available"
      notFoundText="This link may be incorrect or has been removed. Please contact HR for a new link."
      closedText="This onboarding form is closed. Please contact HR."
      successTitle="Details submitted"
      successText={() => 'Thank you! Your onboarding details have reached HR. They will contact you if anything else is needed.'}
      submitLabel="Submit details"
      privacyNote="Your personal, ID and bank details are seen only by Drawlead HR."
    />
  );
};

export default PublicOnboardingPage;
