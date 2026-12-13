# Object groups

An object group is one name for several objects, such as **Enemies** or **Pickups**. In the event editor
**Group: Enemies** works like an object, so one event can handle every kind of enemy at once instead of one
event per enemy. (Clickteam calls these qualifiers.) An object can be in as many groups as you like.

## Make a group and fill it

- **Project > Object groups...** lists the groups. Make a new one, rename it, give it a color and an optional
  icon (an emoji or one or two letters), tick which objects belong to it, or delete it.
- Or select an object and use **Object groups** in the Properties panel: pick a group from **Add to a
  group...** (or make a new one there), and click the **x** on a chip to take the object out.
- Group and object names share one list, so a group can't have the same name as an object.

## Use it in events

- Every place that takes an object also offers the groups: the column of a group in the event grid,
  "Player is overlapping **Group: Enemies**", "Number of **Group: Enemies**", Pick one at random, Destroy,
  alterable values, flags and so on. Collisions work object with group and group with group.
- Conditions only for one kind of object (such as "Is an animation playing?" for Actives) show for a group
  when every object in it is that kind. Movement conditions and actions show when every object in it has
  that movement.
- A group picks copies like an object does. "Player is overlapping Group: Enemies" then "Destroy Group:
  Enemies" destroys only the enemies that touched the player, whichever kind they are. Actions on one of the
  member objects in the same event see the same pick.
- Expressions use the group's name like an object's: `Count("Enemies")` counts every copy of every member,
  and `X("Enemies")` or `Value("Enemies", "Health")` read the copy being worked on. `"Group: Enemies"` works
  too.

## Rename and delete

- Renaming a group is safe: events use it by id, and expressions that name it, such as `Count("Enemies")`,
  are updated for you.
- Deleting a group first says how many events use it. The conditions and actions for that group are removed
  (the objects themselves stay), and expressions that still name it read 0. **Undo** brings it all back.

## Templates

When a template's rows use a group, the group becomes a **group role**, just like objects become roles. On
insert you pick an existing group (a group with the same name is picked for you) or let Eventide make a new
one. A new group gets the objects that play the member roles, and objects the template makes join it.

## File format

Groups are stored in the project as `objectGroups: [{ id, name, color, icon }]`, and each object lists the
groups it is in as `groups: [groupId]`. Both are left out when a project has no groups, so older projects and
older versions of Eventide are not affected.
