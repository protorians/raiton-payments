import {RaitonCommand} from "raiton/core"
import type {Command} from "commander"
import {PaymentsCliService, type CliResult} from "../cli/service.ts"

function emit(result: CliResult, options: Record<string, any> = {}): void {
  if (result.data !== undefined) {
    if (options.json || options.ci) {
      const payload = Array.isArray(result.data)
        ? {code: result.code, data: result.data}
        : {code: result.code, ...((result.data && typeof result.data === "object") ? result.data as object : {result: result.data})}
      process.stdout.write(JSON.stringify(payload) + "\n")
    } else if (result.message) {
      process.stdout.write(`${result.message}\n`)
    } else if (typeof result.data === "string") {
      process.stdout.write(`${result.data}\n`)
    } else {
      process.stdout.write(JSON.stringify(result.data, null, 2) + "\n")
    }
  } else if (result.message) {
    if (options.json || options.ci) process.stdout.write(JSON.stringify({code: result.code, message: result.message}) + "\n")
    else process.stdout.write(`${result.message}\n`)
  }
  process.exitCode = result.code
}

export abstract class PaymentsDomainCommand extends RaitonCommand {
  protected readonly service: PaymentsCliService

  constructor(cli: Command, workdir: string, appdir = "") {
    super(cli, workdir, appdir)
    this.service = new PaymentsCliService(workdir)
  }

  protected get paymentsParent(): Command {
    const existing = this.cli.commands.find(command => command.name() === "payments")
    if (existing) return existing
    return this.cli
      .command("payments")
      .description("Paiements et facturation : checkout, abonnements, plans, entitlements, factures, taxes et dunning (@raiton/payments)")
  }

  protected define(parent: Command, name: string, description: string, configure: (command: Command) => void): Command {
    const existing = parent.commands.find(command => command.name() === name)
    if (existing) {
      if ((existing as any).__raitonPaymentsCommand) return existing
      const index = parent.commands.indexOf(existing)
      if (index >= 0) (parent.commands as Command[]).splice(index, 1)
    }
    const command = parent.command(name).description(description)
    ;(command as any).__raitonPaymentsCommand = true
    configure(command)
    return command
  }

  protected options(command: any): Record<string, any> {
    if (command && typeof command.opts === "function") return command.opts()
    return command && typeof command === "object" ? command : {}
  }

  protected async done(result: CliResult | Promise<CliResult>, options: Record<string, any> = {}): Promise<void> {
    emit(await result, options)
  }
}

export default class PaymentsCommand extends PaymentsDomainCommand {
  readonly name = "payments"
  readonly description = "Paiements et facturation (@raiton/payments)"
  readonly version = "0.1.0-beta.1"

  register(): void {
    const payments = this.paymentsParent

    this.define(payments, "init", "Configure @raiton/payments dans une application Raiton", command => {
      command
        .option("--yes", "Mode non interactif")
        .option("--capabilities <liste>", "Capacités séparées par des virgules (foundation, checkout, subscriptions, plans, entitlements, invoices, taxes, dunning)")
        .option("--provider <fournisseur>", "fake, stripe, paddle ou custom", "fake")
        .option("--currencies <liste>", "Devises supportées séparées par des virgules (EUR, USD, GBP)")
        .option("--default-currency <devise>", "Devise par défaut")
        .option("--orm <orm>", "prisma, drizzle, typeorm, kysely, sequelize, generic")
        .option("--dialect <dialect>", "postgres, mysql, sqlite")
        .option("--directory <directory>", "Répertoire de persistance")
        .option("--multi-tenant", "Active le mode multi-tenant")
        .option("--with-persistence", "Génère les artefacts de persistance")
        .option("--dry-run", "Aucune écriture")
        .option("--force", "Remplace la configuration existante")
        .option("--json", "Sortie JSON")
        .action((cmd: Command) => this.done(this.service.init(this.options(cmd)), this.options(cmd)))
    })

    this.define(payments, "plan", "Crée ou modifie un plan, ses entitlements et un prix", command => {
      command
        .option("--key <clé>", "Clé du plan")
        .option("--plan <clé>", "Alias de --key")
        .option("--name <nom>", "Nom du plan")
        .option("--description <texte>", "Description")
        .option("--version <version>", "Version explicite")
        .option("--status <statut>", "draft, active, archived")
        .option("--entitlements <liste|json>", "Ex. feature:boolean,api:limit:100 ou JSON")
        .option("--price <montant>", "Prix en unités mineures")
        .option("--amount <montant>", "Alias de --price")
        .option("--currency <devise>", "Devise du prix")
        .option("--interval <intervalle>", "day, week, month, year")
        .option("--trial-days <jours>", "Jours d'essai du prix")
        .option("--create", "Force la création d'une nouvelle version")
        .option("--json", "Sortie JSON")
        .action((cmd: Command) => this.done(this.service.plan(this.options(cmd)), this.options(cmd)))
    })

    this.define(payments, "sync", "Synchronise les plans, clients, abonnements et factures fournisseur", command => {
      command
        .option("--file <fichier>", "Fichier JSON de synchronisation")
        .option("--tenant-id <tenant>", "Tenant")
        .option("--json", "Sortie JSON")
        .action((cmd: Command) => this.done(this.service.sync(this.options(cmd)), this.options(cmd)))
    })

    this.define(payments, "doctor", "Diagnostique la configuration, les webhooks, taxes et réconciliations", command => {
      command
        .option("--orm <orm>", "ORM attendu dans le manifeste")
        .option("--json", "Sortie JSON")
        .action((cmd: Command) => this.done(this.service.doctor(this.options(cmd)), this.options(cmd)))
    })

    this.define(payments, "capabilities", "Liste les capacités, dépendances et surfaces", command => {
      command
        .option("--json", "Sortie JSON")
        .action((cmd: Command) => this.done(this.service.capabilities(this.options(cmd)), this.options(cmd)))
    })

    this.define(payments, "generate", "Génère le schéma SQL et le squelette d'adaptateur ORM-agnostique", command => {
      command
        .option("--orm <orm>", "prisma, drizzle, typeorm, kysely, sequelize, generic")
        .option("--dialect <dialect>", "postgres, mysql, sqlite")
        .option("--entity <nom>", "Entité(s) à générer")
        .option("--prefix <prefix>", "Préfixe des tables")
        .option("--patch", "Met à jour les fichiers générés")
        .option("--dry-run", "Aucune écriture")
        .option("--force", "Remplace les fichiers non générés")
        .option("--json", "Sortie JSON")
        .action((cmd: Command) => this.done(this.service.generate(this.options(cmd)), this.options(cmd)))
    })

    this.define(payments, "checkout", "Crée une session de checkout idempotente", command => {
      command
        .option("--plan <clé>", "Clé du plan")
        .option("--price-id <id>", "Prix explicite")
        .option("--customer-id <id>", "Client existant")
        .option("--email <email>", "Email pour créer un client")
        .option("--idempotency-key <clé>", "Clé d'idempotence")
        .option("--actor-id <acteur>", "Acteur")
        .option("--tenant-id <tenant>", "Tenant")
        .option("--json", "Sortie JSON")
        .action((cmd: Command) => this.done(this.service.checkout(this.options(cmd)), this.options(cmd)))
    })

    this.define(payments, "subscribe", "Crée un abonnement avec essai optionnel", command => {
      command
        .option("--plan <clé>", "Clé du plan")
        .option("--price-id <id>", "Prix explicite")
        .option("--customer-id <id>", "Client existant")
        .option("--email <email>", "Email pour créer un client")
        .option("--trial-days <jours>", "Jours d'essai")
        .option("--idempotency-key <clé>", "Clé d'idempotence")
        .option("--actor-id <acteur>", "Acteur")
        .option("--tenant-id <tenant>", "Tenant")
        .option("--json", "Sortie JSON")
        .action((cmd: Command) => this.done(this.service.subscribe(this.options(cmd)), this.options(cmd)))
    })

    this.define(payments, "invoice", "Génère, lit ou paie une facture", command => {
      command
        .option("--subscription <id>", "Génère une facture pour l'abonnement")
        .option("--invoice <id>", "Facture à lire ou payer")
        .option("--pay", "Paie la facture indiquée")
        .option("--customer-id <id>", "Client")
        .option("--amount <montant>", "Montant en unités mineures")
        .option("--currency <devise>", "Devise")
        .option("--description <texte>", "Description de ligne")
        .option("--jurisdiction <code>", "Juridiction fiscale")
        .option("--status <statut>", "Filtre de statut")
        .option("--idempotency-key <clé>", "Clé d'idempotence")
        .option("--actor-id <acteur>", "Acteur")
        .option("--tenant-id <tenant>", "Tenant")
        .option("--json", "Sortie JSON")
        .action((cmd: Command) => this.done(this.service.invoice(this.options(cmd)), this.options(cmd)))
    })

    this.define(payments, "dunning", "Liste ou traite les tentatives de recouvrement échues", command => {
      command
        .option("--process", "Traite les tentatives échues")
        .option("--subscription-id <id>", "Filtre abonnement")
        .option("--status <statut>", "Filtre de statut")
        .option("--actor-id <acteur>", "Acteur")
        .option("--tenant-id <tenant>", "Tenant")
        .option("--json", "Sortie JSON")
        .action((cmd: Command) => this.done(this.service.dunning(this.options(cmd)), this.options(cmd)))
    })

    payments.action((cmd: Command) => this.done(this.service.doctor(this.options(cmd)), this.options(cmd)))
  }
}

export {PaymentsCommand}
