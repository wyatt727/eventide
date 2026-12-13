# Event templates

A template is a group of events you wrote once and want again in other projects: a custom movement, a health
bar, a pause menu. Save it to your template library, then insert it into any project. It arrives as normal,
editable rows, exactly as if you had typed them.

## Save a template

- Right-click a group (or press and hold on a touch screen) and choose **Save as template...**, or use the
  **template** button on the group's header.
- You can also select some rows and choose **Save rows as template...**. They are put in a new group first
  (one undo step).
- Give it a name and, if you like, a description.
- Every object the rows use becomes a **role**, named after the object. Rename roles here if a more general
  name fits better (for example "Player" instead of "Gloomling"). Expressions such as `X("Gloomling")` follow
  the new name.

The template also remembers what the rows use besides objects: named alterable values and texts (with their
starting values), flags, global values and texts, frames, sounds, and groups outside the template.

## Insert a template

- In the event editor, click **Templates > Insert template...**, right-click a row and choose
  **Insert template below...**, or use **Insert > Insert event template...** from the menu bar.
- Pick the template, then choose which object plays each role. Objects with the same name and type are picked
  for you. Choose **New static Active** (or the role's type) to have Eventide make one with that name. New
  objects can be placed in the middle of the frame for you.
- Named alterable values are matched by name on the object you pick. Missing ones are added, using the same
  letter if it is free, with the template's starting value. Lines that said `A` are changed to the letter used.
- Globals, frames and sounds are matched by name and added if missing.
- The rows land as one new group below the selected row (or at the end). **Undo** removes the whole insert,
  including any objects and globals it made.

## The library

**Templates > Template library...** lists your templates. You can insert, rename, edit the description,
delete, and export each one as a `.eventide-template.json` file. **Import...** reads one template or a whole
library file, and **Export all** saves every template in one file (handy for backups or moving to another
computer or browser).

Templates live in this browser, not inside your projects. A project only holds the rows you inserted, so
project files stay the same as before.

## Object groups in templates

When the rows use an object group (such as **Group: Enemies**), the group becomes a **group role**, the same
way objects become roles. On insert, pick one of the project's groups for each group role (a group with the
same name is picked for you) or let Eventide make a new group. A new group gets the objects that play the
member roles, and objects the template makes join it too. Expressions such as `Count("Enemies")` follow the
group you pick.

## The examples

The library starts with two examples:

- **Custom 8-direction movement (static object)**: a static Active moved by changing its X and Y while arrow
  keys are held. Its speed is the alterable value "Speed" (A), starting at 3.
- **Custom 8-direction movement (keys + gamepad)**: the same, plus the left stick or D-pad of any gamepad. A
  gentle push on the stick moves slower, and diagonals are not faster.

Insert one, run the frame, and move with the arrow keys (or a controller). If you delete them, **Add the
examples back** in the library brings them back.

## File format

A template file is JSON with `"format": "eventide-template"`. Rows use `@role:r1` in place of object ids, and
the `roles` list gives each role's name, type, alterable values and texts, and flags. Object groups use
`@ogroup:og1`, and the `objectGroups` list gives each group role's name, color, icon and member roles. A library file has
`"format": "eventide-template-library"` and a `templates` list.
