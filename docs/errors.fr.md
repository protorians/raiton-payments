[English](./errors.md) | **Français**

# Catalogue d'erreurs — @raiton/payments

Chaque erreur publique expose un code stable `PAYMENTS_*`, un message français par défaut, un statut HTTP, des détails optionnels et une ancre de documentation. Les codes ne révèlent jamais un secret, une donnée de carte ni l'existence d'un enregistrement d'un autre tenant.

| Code | Statut | Signification | Remédiation |
|---|---|---|---|
| `PAYMENTS_CONFIG_INVALID` | 500 | La configuration est invalide. | Corrigez les champs signalés puis exécutez `raiton payments doctor`. |
| `PAYMENTS_CAPABILITY_UNKNOWN` | 500 | Capacité inconnue. | Utilisez un identifiant, un code à 3 chiffres ou un alias de `CAPABILITIES`. |
| `PAYMENTS_CAPABILITY_DEPENDENCY` | 500 | Une dépendance de capacité manque. | Activez la capacité requise (dépendances fail-closed). |
| `PAYMENTS_CAPABILITY_DISABLED` | 403 | Capacité désactivée. | Activez-la dans la configuration ou via `raiton payments init`. |
| `PAYMENTS_SECRET_MISSING` | 500 | Un secret requis est absent. | Définissez `PAYMENTS_API_KEY` et `PAYMENTS_WEBHOOK_SECRET`. |
| `PAYMENTS_ADAPTER_MISSING` | 500 | Aucun adaptateur de persistance ni kernel configuré. | Fournissez `MemoryPaymentsAdapter`, un adaptateur généré ou montez le plugin. |
| `PAYMENTS_ADAPTER_INCOMPLETE` | 500 | L'adaptateur n'implémente pas les opérations ou capacités requises. | Implémentez les opérations manquantes nommées dans les détails ; régénérez l'adaptateur. |
| `PAYMENTS_PROVIDER_INVALID` | 500 | Configuration du fournisseur invalide. | Utilisez `fake`, `stripe`, `paddle` ou un fournisseur personnalisé injecté. |
| `PAYMENTS_PROVIDER_ERROR` | 502 | Le fournisseur a retourné une erreur. | Inspectez le statut/code fournisseur et réessayez selon la politique. |
| `PAYMENTS_PROVIDER_UNAVAILABLE` | 503 | Le fournisseur est injoignable. | Vérifiez la connectivité et réessayez selon la politique. |
| `PAYMENTS_PROVIDER_PAYMENT_FAILED` | 402 | Le fournisseur a refusé le paiement. | Réessayez, relancez via dunning ou demandez au client de mettre à jour son moyen de paiement. |
| `PAYMENTS_CARD_DATA_FORBIDDEN` | 422 | Des données de carte ont été fournies. | Utilisez une session hébergée ou un jeton fournisseur ; n'envoyez jamais PAN/CVV. |
| `PAYMENTS_VALIDATION_FAILED` | 422 | La requête est invalide. | Corrigez le champ signalé. |
| `PAYMENTS_IDEMPOTENCY_REQUIRED` | 422 | Une clé d'idempotence est requise. | Fournissez un `idempotencyKey` non vide. |
| `PAYMENTS_IDEMPOTENCY_CONFLICT` | 409 | L'opération a déjà été traitée avec un autre contenu. | Réutilisez la clé/résultat d'origine ou utilisez une nouvelle clé. |
| `PAYMENTS_TENANT_FORBIDDEN` | 403 | Tenant absent ou accès refusé. | Résolvez le tenant côté serveur en mode multi-tenant. |
| `PAYMENTS_PERMISSION_DENIED` | 403 | L'acteur n'a pas la permission. | Authentifiez-vous et utilisez un scope ou rôle autorisé. |
| `PAYMENTS_CUSTOMER_NOT_FOUND` | 404 | Client introuvable dans le périmètre. | Vérifiez l'identifiant client et le tenant effectif. |
| `PAYMENTS_PLAN_NOT_FOUND` | 404 | Plan introuvable dans le périmètre. | Vérifiez la clé/id/version du plan et le tenant. |
| `PAYMENTS_PLAN_CONFLICT` | 409 | Cette version de plan existe déjà. | Changez la version ou mettez à jour le plan existant. |
| `PAYMENTS_PLAN_INVALID` | 422 | Le plan est invalide. | Corrigez les droits, doublons ou statuts. |
| `PAYMENTS_PRICE_NOT_FOUND` | 404 | Prix introuvable dans le périmètre. | Vérifiez l'identifiant, la devise et l'intervalle. |
| `PAYMENTS_PRICE_INVALID` | 422 | Le prix est invalide. | Fournissez un montant positif et un intervalle valide. |
| `PAYMENTS_CURRENCY_UNSUPPORTED` | 422 | Devise non configurée. | Ajoutez la devise à `currencies` ou utilisez-en une prise en charge. |
| `PAYMENTS_INTERVAL_UNSUPPORTED` | 422 | Intervalle de facturation non configuré. | Utilisez day, week, month ou year selon la configuration. |
| `PAYMENTS_TRIAL_INVALID` | 422 | Durée d'essai hors bornes. | Utilisez un entier entre 0 et `trials.maxDays`. |
| `PAYMENTS_CHECKOUT_NOT_FOUND` | 404 | Session de checkout introuvable dans le périmètre. | Vérifiez l'identifiant de session et le tenant. |
| `PAYMENTS_CHECKOUT_NOT_PAYABLE` | 409 | La session ne peut plus être payée. | Créez une nouvelle session de checkout. |
| `PAYMENTS_CHECKOUT_INVALID` | 422 | Demande de checkout invalide. | Corrigez les champs plan/prix/devise/client. |
| `PAYMENTS_WEBHOOK_INVALID` | 401 | Signature ou horodatage du webhook invalide. | Vérifiez le secret de signature et la tolérance temporelle. |
| `PAYMENTS_WEBHOOK_STALE` | 401 | Le webhook est hors fenêtre de tolérance. | Rejetez le rejeu ; synchronisez les horloges. |
| `PAYMENTS_SUBSCRIPTION_NOT_FOUND` | 404 | Abonnement introuvable dans le périmètre. | Vérifiez l'identifiant et le tenant. |
| `PAYMENTS_SUBSCRIPTION_NOT_ACTIVE` | 409 | Abonnement non actif pour cette action. | Vérifiez le statut avant de changer de plan. |
| `PAYMENTS_SUBSCRIPTION_CHANGE_INVALID` | 422 | Changement d'abonnement invalide. | Fournissez un plan/prix cible et un mode de prorata valides. |
| `PAYMENTS_SUBSCRIPTION_CANCELED` | 409 | Abonnement déjà annulé. | Lisez l'abonnement au lieu de le modifier. |
| `PAYMENTS_ENTITLEMENT_DENIED` | 403 | Droit non accordé. | Souscrivez à un plan qui inclut la feature ou accordez-le explicitement. |
| `PAYMENTS_ENTITLEMENT_NOT_FOUND` | 404 | Droit introuvable dans le périmètre. | Vérifiez la feature et le périmètre. |
| `PAYMENTS_INVOICE_NOT_FOUND` | 404 | Facture introuvable dans le périmètre. | Vérifiez l'identifiant et le tenant. |
| `PAYMENTS_INVOICE_INVALID` | 422 | Facture invalide. | Corrigez les lignes, le client, la devise ou le statut. |
| `PAYMENTS_INVOICE_NOT_PAYABLE` | 409 | Facture non payable dans son état actuel. | Vérifiez les statuts payée/annulée/brouillon. |
| `PAYMENTS_INVOICE_NOT_EDITABLE` | 409 | Facture non modifiable. | Créez un avoir à la place. |
| `PAYMENTS_CREDIT_NOTE_EXCEEDED` | 422 | L'avoir dépasse le montant facturé. | Réduisez le montant de l'avoir. |
| `PAYMENTS_REFUND_EXCEEDED` | 422 | Le remboursement dépasse le montant payé. | Réduisez le montant du remboursement. |
| `PAYMENTS_REFUND_NOT_FOUND` | 404 | Remboursement introuvable dans le périmètre. | Vérifiez l'identifiant et le tenant. |
| `PAYMENTS_PAYMENT_NOT_FOUND` | 404 | Paiement introuvable dans le périmètre. | Vérifiez l'identifiant et le tenant. |
| `PAYMENTS_TAX_JURISDICTION_UNKNOWN` | 422 | Aucune règle fiscale ne correspond à la juridiction. | Ajoutez une règle dans `taxes.rules` ou injectez un fournisseur fiscal ; aucun taux n'est inventé. |
| `PAYMENTS_TAX_EXEMPTION_INVALID` | 422 | Exonération fiscale invalide. | Corrigez le motif, l'identifiant de certificat ou la date. |
| `PAYMENTS_TAX_PROVIDER_ERROR` | 502 | Le fournisseur fiscal a échoué. | Vérifiez sa disponibilité et réessayez. |
| `PAYMENTS_DUNNING_NOT_FOUND` | 404 | Tentative de recouvrement introuvable dans le périmètre. | Vérifiez l'identifiant et le tenant. |
| `PAYMENTS_DUNNING_CAPACITY` | 409 | Aucune tentative de recouvrement ne peut être planifiée. | Vérifiez `dunning.maxAttempts` et `retryDelaysSeconds`. |
| `PAYMENTS_RECONCILIATION_NOT_FOUND` | 404 | Écart de réconciliation introuvable. | Vérifiez l'identifiant et le périmètre. |
| `PAYMENTS_QUOTA_EXCEEDED` | 429 | Le quota configuré est atteint. | Inspectez la dimension/limite et augmentez les quotas si voulu. |
| `PAYMENTS_NOT_IMPLEMENTED` | 501 | Opération non implémentée. | Utilisez une action supportée ou mettez à jour le paquet. |
