import { useParams } from "react-router";

import { WizardEntry } from "@/components/organisms/wizard/WizardEntry";

/** The wizard root — resumes the workflow at the step it reached (WizardEntry). */
export function WizardRedirect() {
  const { id } = useParams<{ id: string }>();

  return <WizardEntry workflowId={id ?? ""} />;
}
