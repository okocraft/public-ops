package net.okocraft.e2ehelper;

import net.kyori.adventure.key.Key;
import net.kyori.adventure.sound.Sound;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Entity;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.event.Cancellable;
import org.bukkit.event.Event;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityEvent;
import org.bukkit.event.entity.EntityTeleportEvent;
import org.bukkit.event.player.PlayerEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.bukkit.plugin.Plugin;
import org.bukkit.plugin.java.JavaPlugin;

import java.util.Locale;
import java.util.UUID;

/**
 * Test-only console commands for end-to-end tests. Every result is logged as a single line
 * {@code E2E <TAG> key=value key=value} that the test harness parses. Commands run on the main
 * thread, so this plugin is for Paper only (it is not Folia-compatible).
 */
public final class E2eHelperPlugin extends JavaPlugin {

    private final Listener listener = new Listener() {
    };

    private void out(String tag, String fields) {
        getLogger().info("E2E " + tag + (fields.isEmpty() ? "" : " " + fields));
    }

    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        if (!sender.equals(getServer().getConsoleSender())) {
            sender.sendMessage("Console only.");
            return true;
        }
        try {
            switch (command.getName()) {
                case "e2epos" -> position(args[0]);
                case "e2espawn" -> spawn(args);
                case "e2ehealth" -> health(args[0]);
                case "e2eexists" -> exists(args[0]);
                case "e2eequip" -> equip(args);
                case "e2elisten" -> listen(args[0]);
                case "e2esound" -> sound(args[0], args[1]);
                case "e2ecount" -> count(args);
                case "e2ecancel" -> cancel(args[0]);
                default -> {
                    return false;
                }
            }
        } catch (RuntimeException | ReflectiveOperationException e) {
            out("ERROR", "command=" + command.getName() + " message=" + String.valueOf(e.getMessage()).replace(' ', '_'));
        }
        return true;
    }

    private Player player(String name) {
        Player player = getServer().getPlayerExact(name);
        if (player == null) {
            throw new IllegalArgumentException("no_such_player");
        }
        return player;
    }

    private void position(String name) {
        Player p = player(name);
        Location l = p.getLocation();
        String vehicle = p.getVehicle() == null ? "none" : p.getVehicle().getType().name();
        out("POS", String.format(Locale.ROOT, "player=%s world=%s x=%.2f y=%.2f z=%.2f vehicle=%s",
                p.getName(), l.getWorld().getKey(), l.getX(), l.getY(), l.getZ(), vehicle));
    }

    /** {@code e2espawn <type> <name|-> <x> <y> <z>} in the first loaded world. */
    private void spawn(String[] a) {
        World world = getServer().getWorlds().getFirst();
        Location at = new Location(world, Double.parseDouble(a[2]), Double.parseDouble(a[3]), Double.parseDouble(a[4]));
        Entity entity = world.spawnEntity(at, EntityType.valueOf(a[0].toUpperCase(Locale.ROOT)));
        if (!a[1].equals("-")) {
            entity.customName(Component.text(a[1]));
            entity.setCustomNameVisible(true);
        }
        if (entity instanceof LivingEntity living) {
            living.setAI(false);
        }
        out("SPAWNED", "type=" + a[0] + " id=" + entity.getEntityId() + " uuid=" + entity.getUniqueId());
    }

    /** Plays a sound through the Adventure API, as plugins do, so that the client receives its registry id. */
    private void sound(String player, String key) {
        Player p = getServer().getPlayerExact(player);
        if (p == null) {
            out("ERROR", "command=e2esound message=no_such_player");
            return;
        }
        p.playSound(Sound.sound(Key.key(key), Sound.Source.MASTER, 1f, 1f));
        out("SOUND", "player=" + player + " key=" + key);
    }

    /** The largest cuboid {@code e2ecount} scans: the scan runs on the server thread. */
    private static final long MAX_COUNT_VOLUME = 1_000_000L;

    /** Counts the blocks of one material in a cuboid: {@code e2ecount <material> <x1> <y1> <z1> <x2> <y2> <z2> [world]}. */
    private void count(String[] a) {
        Material material = Material.valueOf(a[0].toUpperCase(Locale.ROOT));
        World world = a.length > 7 ? getServer().getWorld(a[7]) : getServer().getWorlds().getFirst();
        if (world == null) {
            out("ERROR", "command=e2ecount message=no_such_world");
            return;
        }
        int[] c = new int[6];
        for (int i = 0; i < 6; i++) {
            c[i] = Integer.parseInt(a[i + 1]);
        }
        long volume = (Math.abs((long) c[0] - c[3]) + 1) * (Math.abs((long) c[1] - c[4]) + 1) * (Math.abs((long) c[2] - c[5]) + 1);
        if (volume > MAX_COUNT_VOLUME) {
            out("ERROR", "command=e2ecount message=too_large volume=" + volume + " max=" + MAX_COUNT_VOLUME);
            return;
        }
        int total = 0;
        for (int x = Math.min(c[0], c[3]); x <= Math.max(c[0], c[3]); x++) {
            for (int y = Math.min(c[1], c[4]); y <= Math.max(c[1], c[4]); y++) {
                for (int z = Math.min(c[2], c[5]); z <= Math.max(c[2], c[5]); z++) {
                    if (world.getBlockAt(x, y, z).getType() == material) {
                        total++;
                    }
                }
            }
        }
        out("COUNT", "material=" + material.name().toLowerCase(Locale.ROOT) + " value=" + total);
    }

    private void health(String uuid) {
        Entity entity = getServer().getEntity(UUID.fromString(uuid));
        String value = entity instanceof LivingEntity living && entity.isValid() ? String.valueOf(living.getHealth()) : "gone";
        out("HEALTH", "uuid=" + uuid + " value=" + value);
    }

    private void exists(String uuid) {
        Entity entity = getServer().getEntity(UUID.fromString(uuid));
        out("EXISTS", "uuid=" + uuid + " value=" + (entity != null && entity.isValid()));
    }

    /** {@code e2eequip <player> <head|chest|legs|feet|hand|off_hand> <material|air>}. */
    private void equip(String[] a) {
        Player p = player(a[0]);
        EquipmentSlot slot = EquipmentSlot.valueOf(a[1].toUpperCase(Locale.ROOT));
        ItemStack item = a[2].equals("air") ? null : new ItemStack(Material.valueOf(a[2].toUpperCase(Locale.ROOT)));
        p.getInventory().setItem(slot, item);
        out("EQUIPPED", "player=" + p.getName() + " slot=" + a[1] + " item=" + a[2]);
    }

    /** Registers a MONITOR listener that logs each call of the named event class. */
    @SuppressWarnings("unchecked")
    private void listen(String className) throws ClassNotFoundException {
        Class<?> found = findClass(className);
        if (!Event.class.isAssignableFrom(found)) {
            throw new IllegalArgumentException("not_an_event");
        }
        getServer().getPluginManager().registerEvent((Class<? extends Event>) found, listener, EventPriority.MONITOR,
                (ignored, event) -> {
                    if (!found.isInstance(event)) {
                        return;
                    }
                    out("EVENT", describe(found, event));
                }, this, false);
        out("LISTENING", "event=" + found.getSimpleName());
    }

    /** The getters that name the player or entity behind an event, in the order they are tried. */
    private static final String[] ACTOR_GETTERS = {"getPlayer", "getWhoClicked", "getEntity"};

    /** The getters that give the reason an event happened (a portal create reason, a teleport cause, ...). */
    private static final String[] REASON_GETTERS = {"getReason", "getCreateReason", "getCause", "getSpawnReason", "getChangeReason"};

    /**
     * The {@code EVENT} fields of one call: {@code name}, {@code cancelled} (when cancellable),
     * {@code entity} (the actor's type, unless the event is a player event) and {@code player} (the actor, when it is a player), {@code world} (its
     * namespaced key) and {@code reason} (an enum such as the portal create reason or teleport cause).
     * Everything beyond the name is read through the getters the event class has (best effort: an
     * event without them prints less, and the world of a teleport is its destination).
     */
    private static String describe(Class<?> declared, Event event) {
        StringBuilder fields = new StringBuilder("name=" + event.getClass().getSimpleName());
        if (event instanceof Cancellable cancellable) {
            fields.append(" cancelled=").append(cancellable.isCancelled());
        }
        Entity actor = null;
        if (event instanceof PlayerEvent playerEvent) {
            actor = playerEvent.getPlayer();
        } else if (event instanceof EntityEvent entityEvent) {
            actor = entityEvent.getEntity();
        } else {
            for (String getter : ACTOR_GETTERS) {
                if (call(declared, event, getter) instanceof Entity found) {
                    actor = found;
                    break;
                }
            }
        }
        if (actor != null && !(event instanceof PlayerEvent)) {
            fields.append(" entity=").append(actor.getType().name());
        }
        if (actor instanceof Player player) {
            fields.append(" player=").append(token(player.getName()));
        }
        World world = worldOf(declared, event, actor);
        if (world != null) {
            fields.append(" world=").append(token(world.getKey().toString()));
        }
        for (String getter : REASON_GETTERS) {
            if (call(declared, event, getter) instanceof Enum<?> reason) {
                fields.append(" reason=").append(reason.name());
                break;
            }
        }
        return fields.toString();
    }

    /**
     * The world an event is about. For a teleport (player or entity, portals included) it is the
     * destination, because a log line that names the source would hide where the actor went;
     * otherwise the event's own {@code getWorld()}, then the actor's world.
     */
    private static World worldOf(Class<?> declared, Event event, Entity actor) {
        Location to = null;
        if (event instanceof PlayerTeleportEvent teleport) {
            to = teleport.getTo();
        } else if (event instanceof EntityTeleportEvent teleport) {
            to = teleport.getTo();
        }
        if (to != null && to.getWorld() != null) {
            return to.getWorld();
        }
        if (call(declared, event, "getWorld") instanceof World found) {
            return found;
        }
        return actor == null ? null : actor.getWorld();
    }

    /** Calls a public no-argument getter of the declared event class; {@code null} when there is none or it fails. */
    private static Object call(Class<?> declared, Event event, String getter) {
        try {
            return declared.getMethod(getter).invoke(event);
        } catch (ReflectiveOperationException | RuntimeException e) {
            return null;
        }
    }

    /** A value of a log field: the harness splits fields at spaces. */
    private static String token(String value) {
        return value.replaceAll("\\s+", "_");
    }

    /** Registers a LOWEST listener that cancels every call of the named event class and logs it as {@code E2E CANCELLED}. */
    @SuppressWarnings("unchecked")
    private void cancel(String className) throws ClassNotFoundException {
        Class<?> found = findClass(className);
        if (!Event.class.isAssignableFrom(found) || !Cancellable.class.isAssignableFrom(found)) {
            throw new IllegalArgumentException("not_a_cancellable_event");
        }
        getServer().getPluginManager().registerEvent((Class<? extends Event>) found, listener, EventPriority.LOWEST,
                (ignored, event) -> {
                    if (found.isInstance(event) && event instanceof Cancellable cancellable) {
                        cancellable.setCancelled(true);
                        out("CANCELLED", "name=" + event.getClass().getSimpleName());
                    }
                }, this, false);
        out("CANCELLING", "event=" + found.getSimpleName());
    }

    private Class<?> findClass(String name) throws ClassNotFoundException {
        try {
            return Class.forName(name);
        } catch (ClassNotFoundException ignored) {
            for (Plugin plugin : getServer().getPluginManager().getPlugins()) {
                try {
                    return plugin.getClass().getClassLoader().loadClass(name);
                } catch (ClassNotFoundException ignoredToo) {
                    // try the next plugin class loader
                }
            }
            throw new ClassNotFoundException(name);
        }
    }
}
