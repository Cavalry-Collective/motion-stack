import type { ReactNode } from "react";
import { SquarePlus } from "lucide-react";

import { Badge } from "@/components/atoms/Badge";
import { Button } from "@/components/atoms/Button";
import { Card } from "@/components/atoms/Card";
import { Chip } from "@/components/atoms/Chip";
import { ErrorText } from "@/components/atoms/ErrorText";
import { HelpText } from "@/components/atoms/HelpText";
import { Input } from "@/components/atoms/Input";
import { Inset } from "@/components/atoms/Inset";
import { Label } from "@/components/atoms/Label";
import { ProgressBar } from "@/components/atoms/ProgressBar";
import { Select } from "@/components/atoms/Select";
import { Skeleton, SkeletonLine } from "@/components/atoms/Skeleton";
import { Textarea } from "@/components/atoms/Textarea";
import { Thumb } from "@/components/atoms/Thumb";
import { Banner } from "@/components/molecules/Banner";
import {
  DataTable,
  SubRow,
  TableBody,
  TableCell,
  TableFoot,
  TableHeaderCell,
  TableToolbar,
} from "@/components/molecules/DataTable";
import { Disclosure } from "@/components/molecules/Disclosure";
import { EmptyState } from "@/components/molecules/EmptyState";
import { Field } from "@/components/molecules/Field";
import { MenuItem, MenuPop } from "@/components/molecules/MenuPop";
import { MiniStepper } from "@/components/molecules/MiniStepper";
import { Page, PageHeader } from "@/components/templates/Page";

/**
 * DEV HARNESS — not a product screen, deliberately outside the route registry and
 * the i18n dictionary (its labels name components, not user-facing copy). It exists
 * so every primitive can be rendered and compared against design/app.css in one
 * page. Reachable only with a session, like every other screen inside the app shell.
 */
function Row({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-(--page-section-gap) grid gap-3">
      <h2 className="m-0 font-display text-400 leading-tight font-bold tracking-tight">{title}</h2>
      <Card>
        <div className="flex flex-wrap items-center gap-3">{children}</div>
      </Card>
    </section>
  );
}

export function AtomsPage() {
  return (
    <Page>
      <PageHeader
        title="Atoms"
        description="Every shared primitive, rendered against the design tokens."
      />

      <Row title="Button">
        <Button variant="primary">Primary</Button>
        <Button>Secondary</Button>
        <Button variant="ghost">Ghost</Button>
        <Button variant="danger">Danger</Button>
        <Button size="sm">Small</Button>
        <Button variant="link" size="inline">
          Link
        </Button>
        <Button disabled>Disabled</Button>
      </Row>

      <Row title="Badge">
        <Badge>Neutral</Badge>
        <Badge intent="ok">Succeeded</Badge>
        <Badge intent="warn">Queued</Badge>
        <Badge intent="bad">Failed</Badge>
        <Badge intent="info">SDXL</Badge>
      </Row>

      <Row title="Chip">
        <Chip>All</Chip>
        <Chip pressed>Generated</Chip>
        <Chip>Failed</Chip>
      </Row>

      <Row title="Controls">
        <div className="grid w-full gap-3 sm:grid-cols-2">
          <Field label="Workflow name" help="Shown in the workflows table.">
            <Input defaultValue="Mei — character v1" />
          </Field>
          <Field label="Type">
            <Select defaultValue="character">
              <option value="character">Character</option>
              <option value="location">Location</option>
            </Select>
          </Field>
          <Field label="Trigger word" error="Trigger word is already taken.">
            <Input invalid defaultValue="me1char" />
          </Field>
          <Field label="Description">
            <Textarea />
          </Field>
          <div className="grid gap-1">
            <Label>Standalone label</Label>
            <HelpText>Help text sits under a field.</HelpText>
            <ErrorText>Error text is announced, not just red.</ErrorText>
          </div>
        </div>
      </Row>

      <Row title="Surfaces">
        <Inset className="w-full">Inset — a background shift inside a card.</Inset>
      </Row>

      <Row title="Progress & stepper">
        <ProgressBar value={64} label="Epoch 4 of 10" className="max-w-narrow" />
        <ProgressBar value={100} intent="ok" label="Complete" className="max-w-narrow" />
        <ProgressBar value={30} intent="bad" label="Failed at 30%" className="max-w-narrow" />
        <MiniStepper current={3} total={5} label="Step 3 of 5, Train" />
        <MiniStepper current={null} total={5} label="Complete, 5 of 5" />
      </Row>

      <Row title="Thumbs">
        <div className="grid w-full grid-cols-[repeat(auto-fill,minmax(min(var(--tile-min),100%),1fr))] gap-3">
          <Thumb caption="slot-01" />
          <Thumb tone="b" ratio="square" caption="slot-02" />
          <Thumb tone="c" ratio="wide" caption="slot-03" />
          <Thumb tone="empty" caption="empty" />
        </div>
      </Row>

      <Row title="Banner">
        <div className="grid w-full gap-3">
          <Banner>Ten images queued. This page updates itself.</Banner>
          <Banner intent="warn">Two captions still need review.</Banner>
          <Banner intent="bad">The training run failed. Check the run log.</Banner>
        </div>
      </Row>

      <Row title="Disclosure">
        <Disclosure summary="Advanced" className="w-full">
          <HelpText>Collapsed by default; every advanced block behaves this way.</HelpText>
        </Disclosure>
      </Row>

      <Row title="Skeleton">
        <div className="grid w-full gap-2">
          <SkeletonLine className="w-1/3" />
          <SkeletonLine />
          <Skeleton className="h-6 w-full" />
        </div>
      </Row>

      <Row title="Empty state">
        <EmptyState
          className="w-full"
          icon={SquarePlus}
          title="No workflows yet"
          description="Start one to turn reference photos into a trained LoRA."
          action={<Button variant="primary">New workflow</Button>}
        />
      </Row>

      <Row title="Data table & menu">
        <DataTable
          allowMenuOverflow
          toolbar={<TableToolbar>Toolbar row</TableToolbar>}
          foot={<TableFoot>1–1 of 1</TableFoot>}
        >
          <thead>
            <tr>
              <TableHeaderCell>Name</TableHeaderCell>
              <TableHeaderCell>Progress</TableHeaderCell>
              <TableHeaderCell />
            </tr>
          </thead>
          <TableBody>
            <tr>
              <TableCell>
                Mei — character v1
                <SubRow className="font-mono">me1char</SubRow>
              </TableCell>
              <TableCell>
                <MiniStepper current={3} total={5} label="Step 3 of 5, Train" />
                <SubRow>Train · SDXL epoch 4 of 10</SubRow>
              </TableCell>
              <TableCell className="text-right">
                <MenuPop
                  trigger={
                    <Button size="sm" aria-label="More actions">
                      ⋯
                    </Button>
                  }
                >
                  <MenuItem>Terminate jobs</MenuItem>
                  <MenuItem destructive>Delete workflow</MenuItem>
                </MenuPop>
              </TableCell>
            </tr>
          </TableBody>
        </DataTable>
      </Row>
    </Page>
  );
}
