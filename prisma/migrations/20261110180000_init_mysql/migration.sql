-- CreateTable
CREATE TABLE `Session` (
    `id` VARCHAR(255) NOT NULL,
    `shop` VARCHAR(255) NOT NULL,
    `state` VARCHAR(255) NOT NULL,
    `isOnline` BOOLEAN NOT NULL DEFAULT false,
    `scope` TEXT NULL,
    `expires` DATETIME(3) NULL,
    `accessToken` TEXT NOT NULL,
    `userId` BIGINT NULL,
    `firstName` VARCHAR(255) NULL,
    `lastName` VARCHAR(255) NULL,
    `email` VARCHAR(255) NULL,
    `accountOwner` BOOLEAN NOT NULL DEFAULT false,
    `locale` VARCHAR(64) NULL,
    `collaborator` BOOLEAN NULL DEFAULT false,
    `emailVerified` BOOLEAN NULL DEFAULT false,
    `refreshToken` TEXT NULL,
    `refreshTokenExpires` DATETIME(3) NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AppSettings` (
    `id` VARCHAR(191) NOT NULL,
    `shop` VARCHAR(255) NOT NULL,
    `aiAgentName` VARCHAR(255) NOT NULL DEFAULT 'AI Assistant',
    `systemPrompt` VARCHAR(4000) NOT NULL DEFAULT 'You are a helpful customer support agent for our online store.',
    `allowOrderTracking` BOOLEAN NOT NULL DEFAULT true,
    `allowRefundRequests` BOOLEAN NOT NULL DEFAULT true,
    `allowProductLookup` BOOLEAN NOT NULL DEFAULT true,
    `allowShippingEstimates` BOOLEAN NOT NULL DEFAULT false,
    `allowStorePolicies` BOOLEAN NOT NULL DEFAULT false,
    `returnWindowDays` INTEGER NOT NULL DEFAULT 30,
    `enabledCategories` VARCHAR(500) NOT NULL DEFAULT 'Tracking,Refund,Inquiry',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `AppSettings_shop_key`(`shop`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ChatConversation` (
    `id` VARCHAR(191) NOT NULL,
    `shop` VARCHAR(255) NOT NULL,
    `customerId` VARCHAR(255) NULL,
    `status` VARCHAR(64) NOT NULL DEFAULT 'active',
    `pendingAction` VARCHAR(128) NULL,
    `pendingOrderName` VARCHAR(255) NULL,
    `pendingPayload` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ChatMessage` (
    `id` VARCHAR(191) NOT NULL,
    `conversationId` VARCHAR(191) NOT NULL,
    `sender` VARCHAR(64) NOT NULL,
    `text` TEXT NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ChatMessage_conversationId_idx`(`conversationId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ReturnRequestLog` (
    `id` VARCHAR(191) NOT NULL,
    `shop` VARCHAR(255) NOT NULL,
    `shopifyReturnId` VARCHAR(255) NULL,
    `returnName` VARCHAR(255) NULL,
    `orderId` VARCHAR(255) NOT NULL,
    `orderName` VARCHAR(255) NOT NULL,
    `customerEmail` VARCHAR(255) NOT NULL,
    `itemTitle` VARCHAR(500) NOT NULL,
    `quantity` INTEGER NOT NULL DEFAULT 1,
    `reason` VARCHAR(500) NOT NULL,
    `note` TEXT NULL,
    `status` VARCHAR(64) NOT NULL DEFAULT 'REQUESTED',
    `refundAmount` DOUBLE NULL,
    `currency` VARCHAR(16) NOT NULL DEFAULT 'USD',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `ReturnRequestLog_shop_status_idx`(`shop`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `BillingSettings` (
    `id` VARCHAR(64) NOT NULL DEFAULT 'default',
    `currency` VARCHAR(16) NOT NULL DEFAULT 'USD',
    `trialEnabled` BOOLEAN NOT NULL DEFAULT true,
    `trialDays` INTEGER NOT NULL DEFAULT 7,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Plan` (
    `id` VARCHAR(191) NOT NULL,
    `code` VARCHAR(64) NOT NULL,
    `name` VARCHAR(255) NOT NULL,
    `description` VARCHAR(2000) NOT NULL DEFAULT '',
    `monthlyPriceUsd` DOUBLE NOT NULL,
    `annualPriceUsd` DOUBLE NOT NULL,
    `hasEmailSupport` BOOLEAN NOT NULL DEFAULT false,
    `maxCategories` INTEGER NOT NULL DEFAULT 3,
    `monthlyAiTokens` INTEGER NOT NULL DEFAULT 50000,
    `active` BOOLEAN NOT NULL DEFAULT true,
    `sortOrder` INTEGER NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Plan_code_key`(`code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ShopAiUsage` (
    `id` VARCHAR(191) NOT NULL,
    `shop` VARCHAR(255) NOT NULL,
    `periodStart` DATETIME(3) NOT NULL,
    `tokensUsed` INTEGER NOT NULL DEFAULT 0,
    `updatedAt` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ShopAiUsage_shop_idx`(`shop`),
    UNIQUE INDEX `ShopAiUsage_shop_periodStart_key`(`shop`, `periodStart`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ShopSubscription` (
    `id` VARCHAR(191) NOT NULL,
    `shop` VARCHAR(255) NOT NULL,
    `planId` VARCHAR(191) NOT NULL,
    `interval` VARCHAR(64) NOT NULL DEFAULT 'EVERY_30_DAYS',
    `status` VARCHAR(64) NOT NULL DEFAULT 'pending',
    `shopifySubscriptionId` VARCHAR(255) NULL,
    `confirmationUrl` TEXT NULL,
    `trialEndsAt` DATETIME(3) NULL,
    `currentPeriodEnd` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `ShopSubscription_shop_key`(`shop`),
    INDEX `ShopSubscription_planId_idx`(`planId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `EmailConnection` (
    `id` VARCHAR(191) NOT NULL,
    `shop` VARCHAR(255) NOT NULL,
    `provider` VARCHAR(64) NOT NULL,
    `emailAddress` VARCHAR(255) NOT NULL,
    `encryptedCredentials` TEXT NOT NULL,
    `status` VARCHAR(64) NOT NULL DEFAULT 'CONNECTED',
    `lastError` TEXT NULL,
    `lastVerifiedAt` DATETIME(3) NULL,
    `lastSyncedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `EmailConnection_shop_key`(`shop`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `EmailOAuthNonce` (
    `nonce` VARCHAR(255) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`nonce`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `EmailTicket` (
    `id` VARCHAR(191) NOT NULL,
    `shop` VARCHAR(255) NOT NULL,
    `providerMessageId` VARCHAR(255) NOT NULL,
    `threadKey` VARCHAR(255) NOT NULL DEFAULT '',
    `direction` VARCHAR(32) NOT NULL DEFAULT 'inbound',
    `fromAddress` VARCHAR(512) NOT NULL,
    `subject` VARCHAR(998) NOT NULL DEFAULT '(no subject)',
    `bodyPreview` VARCHAR(1000) NOT NULL DEFAULT '',
    `fullBody` LONGTEXT NOT NULL,
    `status` VARCHAR(32) NOT NULL DEFAULT 'inbox',
    `aiDraft` LONGTEXT NULL,
    `category` VARCHAR(128) NOT NULL DEFAULT 'General',
    `receivedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `syncedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `EmailTicket_shop_status_receivedAt_idx`(`shop`, `status`, `receivedAt`),
    INDEX `EmailTicket_shop_threadKey_receivedAt_idx`(`shop`, `threadKey`, `receivedAt`),
    INDEX `EmailTicket_shop_category_status_idx`(`shop`, `category`, `status`),
    UNIQUE INDEX `EmailTicket_shop_providerMessageId_key`(`shop`, `providerMessageId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ChatMessage` ADD CONSTRAINT `ChatMessage_conversationId_fkey` FOREIGN KEY (`conversationId`) REFERENCES `ChatConversation`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ShopSubscription` ADD CONSTRAINT `ShopSubscription_planId_fkey` FOREIGN KEY (`planId`) REFERENCES `Plan`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
