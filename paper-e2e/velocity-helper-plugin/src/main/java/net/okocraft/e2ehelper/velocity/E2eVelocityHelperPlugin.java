package net.okocraft.e2ehelper.velocity;

import com.google.inject.Inject;
import com.velocitypowered.api.command.CommandSource;
import com.velocitypowered.api.command.SimpleCommand;
import com.velocitypowered.api.event.PostOrder;
import com.velocitypowered.api.event.ResultedEvent;
import com.velocitypowered.api.event.Subscribe;
import com.velocitypowered.api.event.proxy.ProxyInitializeEvent;
import com.velocitypowered.api.proxy.Player;
import com.velocitypowered.api.proxy.ProxyServer;
import com.velocitypowered.api.proxy.server.RegisteredServer;
import org.slf4j.Logger;

import java.util.Arrays;
import java.util.Optional;
import java.util.function.Consumer;

/**
 * Test-only console commands for end-to-end tests of Velocity plugins. Every result is logged as a
 * single line {@code E2E <TAG> key=value key=value} that the test harness parses.
 */
public final class E2eVelocityHelperPlugin {

    private final ProxyServer proxy;
    private final Logger logger;

    @Inject
    public E2eVelocityHelperPlugin(ProxyServer proxy, Logger logger) {
        this.proxy = proxy;
        this.logger = logger;
    }

    @Subscribe
    public void onInitialize(ProxyInitializeEvent event) {
        register("e2eplayers", this::players);
        register("e2eservers", this::servers);
        register("e2eexec", this::execute);
        register("e2ecommand", this::command);
        register("e2elisten", this::listen);
    }

    private void out(String tag, String fields) {
        this.logger.info("E2E " + tag + (fields.isEmpty() ? "" : " " + fields));
    }

    private void register(String name, Consumer<String[]> handler) {
        var meta = this.proxy.getCommandManager().metaBuilder(name).plugin(this).build();
        this.proxy.getCommandManager().register(meta, (SimpleCommand) invocation -> {
            if (!isConsole(invocation.source())) {
                return;
            }
            try {
                handler.accept(invocation.arguments());
            } catch (RuntimeException e) {
                out("ERROR", "command=" + name + " message=" + String.valueOf(e.getMessage()).replace(' ', '_'));
            }
        });
    }

    private boolean isConsole(CommandSource source) {
        return source.equals(this.proxy.getConsoleCommandSource());
    }

    /** {@code e2eplayers}: one line per player, then the count. */
    private void players(String[] args) {
        for (Player player : this.proxy.getAllPlayers()) {
            Optional<String> server = player.getCurrentServer().map(s -> s.getServerInfo().getName());
            out("PLAYER", "name=" + player.getUsername() + " server=" + server.orElse("-"));
        }
        out("PLAYERS", "count=" + this.proxy.getPlayerCount());
    }

    /** {@code e2eservers}: the registered servers. */
    private void servers(String[] args) {
        for (RegisteredServer server : this.proxy.getAllServers()) {
            out("SERVER", "name=" + server.getServerInfo().getName() + " address=" + server.getServerInfo().getAddress()
                    + " players=" + server.getPlayersConnected().size());
        }
    }

    /** {@code e2ecommand <name>}: whether a command is registered (some plugins register theirs after a delay). */
    private void command(String[] args) {
        out("COMMAND", "name=" + args[0] + " exists=" + this.proxy.getCommandManager().hasCommand(args[0]));
    }

    /** {@code e2eexec <player> <command...>}: runs a command as the player, the way the player's own input does. */
    private void execute(String[] args) {
        Player player = this.proxy.getPlayer(args[0]).orElseThrow(() -> new IllegalArgumentException("no_such_player"));
        String command = String.join(" ", Arrays.copyOfRange(args, 1, args.length));
        this.proxy.getCommandManager().executeAsync(player, command).whenComplete((handled, error) -> {
            if (error != null) {
                out("ERROR", "command=e2eexec message=" + String.valueOf(error.getMessage()).replace(' ', '_'));
            } else {
                out("EXECUTED", "player=" + args[0] + " handled=" + handled);
            }
        });
    }

    /** {@code e2elisten <event class>}: logs each call of the event after all other listeners. */
    @SuppressWarnings({"unchecked", "rawtypes"})
    private void listen(String[] args) {
        Class<?> found = findClass(args[0]);
        this.proxy.getEventManager().register(this, (Class) found, PostOrder.LAST, event -> {
            StringBuilder fields = new StringBuilder("name=" + event.getClass().getSimpleName());
            if (event instanceof ResultedEvent<?> resulted) {
                fields.append(" allowed=").append(resulted.getResult().isAllowed());
            }
            out("EVENT", fields.toString());
        });
        out("LISTENING", "event=" + found.getSimpleName());
    }

    /** Finds an event class: a Velocity API event (short name), or a class of any loaded plugin (full name). */
    private Class<?> findClass(String name) {
        String full = name.contains(".") ? name : "com.velocitypowered.api.event." + name;
        try {
            return Class.forName(full);
        } catch (ClassNotFoundException ignored) {
            for (var plugin : this.proxy.getPluginManager().getPlugins()) {
                var instance = plugin.getInstance().orElse(null);
                if (instance == null) {
                    continue;
                }
                try {
                    return instance.getClass().getClassLoader().loadClass(full);
                } catch (ClassNotFoundException ignoredToo) {
                    // try the next plugin's class loader
                }
            }
            throw new IllegalArgumentException("no_such_class");
        }
    }

}
