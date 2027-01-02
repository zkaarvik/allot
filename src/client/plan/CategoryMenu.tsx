import { createContext, memo, useContext } from "react";
import { Button as AriaButton } from "react-aria-components";
import { useCategoryWrites } from "../lib/manage";
import type { MonthCategory, MonthView } from "../lib/plan";
import { cx } from "../ui/cx";
import { ActionItem, ActionMenu, ActionSection, type MenuPoint, PointMenu } from "../ui/Menu";
import { MoreButton } from "../ui/MoreButton";

type Group = MonthView["groups"][number];

export const nameButton =
  "-mx-1 max-w-[calc(100%+0.5rem)] truncate rounded-tab px-1 text-left outline-none data-hovered:underline data-focus-visible:outline-2 data-focus-visible:outline-offset-0 data-focus-visible:outline-focus data-pressed:underline";

/** A list's ids with one moved a place up or down, or null at the end of the list. */
function moved(ids: string[], id: string, step: -1 | 1): string[] | null {
  const index = ids.indexOf(id);
  const other = ids[index + step];
  if (index < 0 || other === undefined) return null;
  const next = [...ids];
  next[index] = other;
  next[index + step] = id;
  return next;
}

interface CategoryMenuProps {
  planId: string;
  category: MonthCategory;
  group: Group;
  onEdit: () => void;
  onHide: () => void;
  onRemove: (mode: "delete" | "merge") => void;
}

/** The ways to change a category (product plan §5.1), from its details, or `at` a right click on its row. */
export function CategoryMenu({ at, ...props }: CategoryMenuProps & { at?: { point: MenuPoint; onClose: () => void } }) {
  const { name } = props.category;
  if (at)
    return (
      <PointMenu at={at.point} label={name} onClose={at.onClose}>
        <CategoryActions {...props} />
      </PointMenu>
    );
  return (
    <ActionMenu label={name} trigger={<MoreButton label={`Change ${name}`} />}>
      <CategoryActions {...props} />
    </ActionMenu>
  );
}

function CategoryActions({ planId, category, group, onEdit, onHide, onRemove }: CategoryMenuProps) {
  const writes = useCategoryWrites(planId);
  const ids = group.categories.map((c) => c.id);
  const up = moved(ids, category.id, -1);
  const down = moved(ids, category.id, 1);
  const order = (categoryIds: string[]) =>
    void writes.orderCategories.run({ groupId: group.id, categoryIds }).catch(() => {});
  const spending = category.role === "spending";

  return (
    <ActionSection>
      {spending && <ActionItem onAction={onEdit}>Edit</ActionItem>}
      <ActionItem isDisabled={!up} onAction={() => up && order(up)}>
        Move up
      </ActionItem>
      <ActionItem isDisabled={!down} onAction={() => down && order(down)}>
        Move down
      </ActionItem>
      <ActionItem
        onAction={() =>
          category.hidden
            ? void writes.updateCategory.run({ categoryId: category.id, hidden: false }).catch(() => {})
            : onHide()
        }
      >
        {category.hidden ? "Show" : "Hide"}
      </ActionItem>
      {spending && <ActionItem onAction={() => onRemove("merge")}>Merge into another category</ActionItem>}
      {spending && (
        <ActionItem tone="danger" onAction={() => onRemove("delete")}>
          Delete
        </ActionItem>
      )}
    </ActionSection>
  );
}

/** What a group's menu is about: the group, with its hidden categories, among all of them. */
export const MenuGroup = createContext<{
  group: Group;
  groups: Group[];
  onRename: () => void;
  onHide: () => void;
} | null>(null);

/** A group's name, which opens the ways to change the group in `MenuGroup`. They're read once it's open, so new figures don't draw it again. */
export const GroupMenu = memo(function GroupMenu({ planId, name }: { planId: string; name: string }) {
  return (
    <ActionMenu
      label={`${name} group`}
      trigger={<AriaButton className={cx(nameButton, "max-sm:min-h-11")}>{name}</AriaButton>}
    >
      <GroupActions planId={planId} />
    </ActionMenu>
  );
});

function GroupActions({ planId }: { planId: string }) {
  const writes = useCategoryWrites(planId);
  const menu = useContext(MenuGroup);
  if (!menu) return null;
  const { group, groups, onRename, onHide } = menu;
  const ids = groups.filter((g) => !g.system).map((g) => g.id);
  const up = moved(ids, group.id, -1);
  const down = moved(ids, group.id, 1);
  const order = (groupIds: string[]) => void writes.orderGroups.run(groupIds).catch(() => {});
  const empty = group.categories.length === 0;

  return (
    <>
      <ActionItem onAction={onRename}>Rename</ActionItem>
      <ActionItem isDisabled={!up} onAction={() => up && order(up)}>
        Move up
      </ActionItem>
      <ActionItem isDisabled={!down} onAction={() => down && order(down)}>
        Move down
      </ActionItem>
      <ActionItem
        onAction={() =>
          group.hidden ? void writes.updateGroup.run({ groupId: group.id, hidden: false }).catch(() => {}) : onHide()
        }
      >
        {group.hidden ? "Show" : "Hide"}
      </ActionItem>
      <ActionItem
        tone="danger"
        isDisabled={!empty}
        textValue="Delete"
        onAction={() => void writes.deleteGroup.run(group.id).catch(() => {})}
      >
        <span className="flex flex-col py-1.5">
          Delete
          {!empty && <span className="text-small text-slate">Delete or move the group's categories first.</span>}
        </span>
      </ActionItem>
    </>
  );
}
