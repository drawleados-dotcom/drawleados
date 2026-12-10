import React from 'react';
import { useParams } from 'react-router-dom';
import { Briefcase } from 'lucide-react';
import MultiStepPublicForm, { API_BASE } from '../components/shared/MultiStepPublicForm';

// Recruitment job application (/apply/:token) — applicants are never logged in.
const PublicApplicationPage = () => {
  const { token } = useParams();
  return (
    <MultiStepPublicForm
      fetchUrl={`${API_BASE}/recruitment/public/apply/${token}`}
      submitUrl={`${API_BASE}/recruitment/public/apply/${token}`}
      uploadUrl={`${API_BASE}/recruitment/public/apply/${token}/upload`}
      eyebrow="Drawlead · Careers"
      icon={Briefcase}
      subtitleFor={(form) => form.department}
      notFoundTitle="Application link not available"
      notFoundText="This link may be incorrect, or the position has been removed."
      closedText="This position is no longer accepting applications."
      successTitle="Application submitted"
      successText={(form) => `Thank you for applying for ${form.title}. Our team will review your application and get in touch with you soon.`}
      submitLabel="Submit application"
      privacyNote="Your details are shared only with Drawlead's hiring team."
    />
  );
};

export default PublicApplicationPage;
