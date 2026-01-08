import Discord, { ApplicationCommandOptionData, ApplicationCommandOptionType, ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType } from 'discord.js';
import Bot from '../core/bot';
import ConfigTool from '../core/configTool';
import { Command } from '../core/types';
import Util from '../core/util';
import PickupModel from '../models/pickup';
import StatsModel from '../models/stats';

const command: Command = {
    cmd: 'leaderboard',
    applicationCommand: {
        global: false,
        getOptions: async (guild) => {
            const options = [
                {
                    name: 'pickup',
                    description: 'Pickup to retrieve leaderboard for',
                    type: ApplicationCommandOptionType.String,
                    required: true,
                    choices: []
                },
                {
                    name: 'page',
                    description: 'Leaderboard page',
                    type: ApplicationCommandOptionType.Number
                }
            ]

            const enabledPickups = await Bot.getInstance().getGuild(guild.id).getEnabledPickups();
            const ratedPickups = enabledPickups.filter(pickup => pickup.rated);

            ratedPickups.forEach(pickup => {
                options[0].choices.push({
                    name: pickup.name,
                    value: pickup.name
                });
            });

            return options as ApplicationCommandOptionData[];
        }
    },
    category: 'info',
    aliases: ['lb'],
    shortDesc: 'Shows top 10 ratings for a given rated pickup',
    desc: 'Shows top 10 ratings for a given rated pickup',
    args: [
        { name: '<pickup>', desc: 'Name of the pickup to show leaderboard of', required: true },
        { name: '[page]', desc: 'Page of the leaderboard, starts with one', required: false }
    ],
    global: false,
    perms: false,
    exec: async (bot, message, params, defaults, interaction) => {
        const guild = interaction ? interaction.guild : message.guild;
        const guildSettings = Bot.getInstance().getGuild(guild.id);
        const emojis = ConfigTool.getConfig().emojis;

        const canUseExternalEmojis = !Util.gotPermissions(message ? message : interaction, 'UseExternalEmojis');

        let page = 1;

        if (params.length > 1) {
            if (!/^\d+$/.test(params[1].toString())) {
                return Util.send(message ? message : interaction, 'error', 'leaderboard page has to be a number');
            }
            page = Math.max(1, +params[1]);
        }

        const pickupSettings = await PickupModel.getPickupSettings(BigInt(guild.id), params[0], true);

        if (!pickupSettings) {
            return Util.send(message ? message : interaction, 'error', 'given pickup not found');
        }

        if (!pickupSettings.rated) {
            return Util.send(message ? message : interaction, 'warn', 'given pickup is not rated, no leaderboard available');
        }

        const totalPlayers = await StatsModel.getLeaderboardPlayerCount(pickupSettings.id);
        const playersPerPage = 10;
        const maxPages = Math.max(1, Math.ceil(totalPlayers / playersPerPage));

        page = Math.min(page, maxPages);

        const makeEmbed = async (currentPage: number): Promise<Discord.EmbedBuilder | null> => {
            const ratings = await StatsModel.getLeaderboardRatings(pickupSettings.id, currentPage);

            if (!ratings || !ratings.ratings || ratings.ratings.length === 0) {
                return null;
            }

            const playerNicks: string[] = [];
            const playerGames: string[] = [];
            const playerRatings: string[] = [];

            ratings.ratings.forEach(player => {
                let rank: string;

                switch (player.rank) {
                    case 1: rank = canUseExternalEmojis ? emojis.lb_leader : '🥇'; break;
                    case 2: rank = ':second_place:'; break;
                    case 3: rank = ':third_place:'; break;
                    default: rank = `#${player.rank}`;
                }

                const name = player.nick;
                const amountOfGames = +player.wins + +player.draws + +player.losses;
                const rankCap = ratings.rankRatingCap || guildSettings.maxRankRatingCap;

                let rankIcon: string;

                if (amountOfGames < 10) {
                    rankIcon = canUseExternalEmojis ? emojis.unranked : '[UNRANKED]';
                } else {
                    const rankKey = Util.tsToRankIcon(player.rating, player.variance, rankCap);
                    rankIcon = canUseExternalEmojis ? emojis[`rank_${rankKey}`] : `[${rankKey.toUpperCase()}]`;
                }

                const winPercentage = Math.round((+player.wins / amountOfGames) * 100);
                const rating = `${rankIcon} ${Util.tsToEloNumber(player.rating)} ± ${Util.tsToEloNumber(player.variance)}`;

                playerNicks.push(`**${rank}** ${Util.removeMarkdown(name)}`);
                playerGames.push(`**${player.wins}** / **${player.draws}** / **${player.losses}** **(${winPercentage}%)**`);
                playerRatings.push(`**${rating}**`);
            });

            const botAvatarUrl = guild.client.user.avatarURL();

            return new Discord.EmbedBuilder()
                .setColor('#126e82')
                .setTitle(`Leaderboard - ${ratings.pickup}`)
                .addFields(
                    { name: 'Player', value: playerNicks.join('\n'), inline: true },
                    { name: 'W / D / L', value: playerGames.join('\n'), inline: true },
                    { name: 'Rating', value: playerRatings.join('\n'), inline: true },
                )
                .setFooter({
                    text: 'Player skill uncertainty taken into account for ranking.\nActive in last 14 days / 10 games required to be ranked',
                    iconURL: botAvatarUrl
                });
        };

        const makeButtons = (currentPage: number, maxPages: number): ActionRowBuilder<ButtonBuilder> => {
            return new ActionRowBuilder<ButtonBuilder>()
                .addComponents(
                    new ButtonBuilder()
                        .setCustomId('lb_prev')
                        .setLabel('◀')
                        .setStyle(ButtonStyle.Primary)
                        .setDisabled(currentPage <= 1),
                    new ButtonBuilder()
                        .setCustomId('lb_page')
                        .setLabel(`${currentPage}/${maxPages}`)
                        .setStyle(ButtonStyle.Secondary)
                        .setDisabled(true),
                    new ButtonBuilder()
                        .setCustomId('lb_next')
                        .setLabel('▶')
                        .setStyle(ButtonStyle.Primary)
                        .setDisabled(currentPage >= maxPages)
                );
        };

        const embed = await makeEmbed(page);

        if (!embed) {
            return Util.send(message ? message : interaction, 'warn', 'there are no ratings stored for this pickup');
        }

        const components = maxPages > 1 ? [makeButtons(page, maxPages)] : [];

        let reply: Discord.Message;
        if (interaction) {
            reply = await interaction.reply({ embeds: [embed], components, fetchReply: true });
        } else {
            reply = await message.channel.send({ embeds: [embed], components });
        }

        if (maxPages <= 1) return;

        const userId = interaction ? interaction.user.id : message.author.id;

        const collector = reply.createMessageComponentCollector({
            componentType: ComponentType.Button,
            time: 120000
        });

        let currentPage = page;

        collector.on('collect', async (interaction) => {
            if (interaction.user.id !== userId) {
                return;
            }

            if (interaction.customId === 'lb_prev') {
                currentPage = Math.max(1, currentPage - 1);
            } else if (interaction.customId === 'lb_next') {
                currentPage = Math.min(maxPages, currentPage + 1);
            }

            const newEmbed = await makeEmbed(currentPage);

            if (newEmbed) {
                await interaction.update({
                    embeds: [newEmbed],
                    components: [makeButtons(currentPage, maxPages)]
                });
            } else {
                await interaction.reply({
                    content: 'failed to load page data',
                    ephemeral: true
                });
            }
        });

        collector.on('end', async () => {
            const disabledButtons = new ActionRowBuilder<ButtonBuilder>()
                .addComponents(
                    new ButtonBuilder()
                        .setCustomId('lb_prev')
                        .setLabel('◀')
                        .setStyle(ButtonStyle.Primary)
                        .setDisabled(true),
                    new ButtonBuilder()
                        .setCustomId('lb_page')
                        .setLabel(`${currentPage}/${maxPages}`)
                        .setStyle(ButtonStyle.Secondary)
                        .setDisabled(true),
                    new ButtonBuilder()
                        .setCustomId('lb_next')
                        .setLabel('▶')
                        .setStyle(ButtonStyle.Primary)
                        .setDisabled(true)
                );

            try {
                await reply.edit({ components: [disabledButtons] });
            } catch (e) {
                // message was probably deleted
            }
        });
    }
}

module.exports = command;