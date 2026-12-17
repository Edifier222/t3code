import { useGT } from "gt-react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListSection } from "../../components/ui/ListSection";
import { useEnvironmentQuery } from "../../state/query";
import { LazosCard, LazosEmptyLine, LazosPage } from "./LazosPage";
import { lazosProjects, useLazosServer } from "./lazosState";

/** Projects, Problems and sprint Watches, read-only; decisions stay on the computer. */
export function LazosProjectsScreen() {
  const gt = useGT();
  const server = useLazosServer();
  const environmentId = server?.connected === true ? server.environmentId : null;
  const query = useEnvironmentQuery(
    environmentId === null ? null : lazosProjects.get({ environmentId, input: {} }),
  );
  const view = query.data;
  const open = view?.projects.filter((project) => project.record.state === "open") ?? [];
  return (
    <LazosPage
      title={gt`Projects`}
      empty={
        view !== null
          ? null
          : {
              title: query.error === null ? gt`Loading Projects…` : gt`Couldn't load Projects`,
              detail: query.error ?? gt`One moment.`,
            }
      }
    >
      <ListSection title={gt`Open`}>
        {open.length === 0 ? (
          <LazosEmptyLine text={gt`No open Projects.`} />
        ) : (
          open.map((project) => {
            const waiting = project.record.proposals.filter(
              (proposal) => proposal.state === "proposed",
            ).length;
            return (
              <LazosCard key={project.record.id}>
                <Text className="text-xs text-foreground-muted">
                  {[
                    project.record.kind === "problem" ? gt`Problem` : gt`Project`,
                    project.record.owner?.name,
                    project.record.due,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>
                <Text className="font-t3-medium text-base text-foreground">{project.title}</Text>
                {project.record.status === undefined ? null : (
                  <Text className="text-sm text-foreground-secondary">
                    {project.record.status.text}
                  </Text>
                )}
                {project.daysLate > 0 ? (
                  <Text className="text-sm text-warning-foreground">
                    {project.ownerSide === "team" && !project.needsYou
                      ? gt`${{ days: project.daysLate }} business days late · team has it`
                      : gt`${{ days: project.daysLate }} business days late`}
                  </Text>
                ) : null}
                {waiting > 0 ? (
                  <Text className="text-xs text-foreground-muted">
                    {gt`${{ count: waiting }} proposals to review on your computer`}
                  </Text>
                ) : null}
              </LazosCard>
            );
          })
        )}
      </ListSection>
      {view === null || view.watches.length === 0 ? null : (
        <ListSection title={gt`Watches`}>
          {view.watches.map((watch) => (
            <LazosCard key={watch.watch.id}>
              <Text className="font-t3-medium text-base text-foreground">{watch.watch.label}</Text>
              {watch.yours.length === 0 ? (
                <Text className="text-sm text-foreground-muted">{gt`Nothing needs a look.`}</Text>
              ) : (
                watch.yours.map((flag) => (
                  <Text key={`${flag.issue}:${flag.flag}`} className="text-sm text-foreground">
                    {`${flag.issue} · ${flag.summary}`}
                  </Text>
                ))
              )}
              {watch.team.length > 0 ? (
                <Text className="text-xs text-foreground-muted">
                  {gt`${{ count: watch.team.length }} the team has`}
                </Text>
              ) : null}
            </LazosCard>
          ))}
        </ListSection>
      )}
    </LazosPage>
  );
}
