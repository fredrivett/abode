-- AlterTable
ALTER TABLE "users" ADD COLUMN     "home_hidden_kinds" "ItemKind"[] DEFAULT ARRAY[]::"ItemKind"[];
